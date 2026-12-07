import type { IncomingMessage } from 'node:http';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Server, type Namespace, type Socket } from 'socket.io';
import { ClusterBus } from '../cluster/cluster-bus.js';
import { RateLimit } from './rate-limit.js';
import { REALTIME_TOPIC, type RealtimeMessage } from './realtime.service.js';
import { REALTIME_STORE } from './realtime.tokens.js';
import type { RealtimeStore } from './realtime-store.js';
import { REALTIME_OPTIONS, rooms, type RealtimeNamespace, type RealtimeOptions, type RealtimeSession } from './realtime.types.js';
import { runTagged } from '../request/query-source.js';

type AdmittedRequest = IncomingMessage & { realtime?: RealtimeSession };

/** Why a socket was closed, as the client hears it in `session.ended`. */
export const ENDED = { invalid: 'invalid-message', tooMany: 'too-many-sockets', rate: 'too-many-messages', expired: 'session-expired' } as const;

/**
 * The socket server, on the app's own HTTP server at `options.path`. A connection is admitted only with a ticket from
 * `POST /realtime/ticket` (one use, 30 s), WebSocket only, from an allowed origin. Each namespace takes only its
 * declared client messages, each shape-checked and rate-limited; anything else closes the socket. The server picks
 * every room; delivery comes from the cluster bus, so any process may send.
 */
@Injectable()
export class RealtimeServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Realtime');
  private io: Server | null = null;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly bus: ClusterBus,
    @Inject(REALTIME_OPTIONS) private readonly options: RealtimeOptions,
    @Inject(REALTIME_STORE) private readonly store: RealtimeStore,
  ) {}

  onApplicationBootstrap(): void {
    const http = this.adapterHost.httpAdapter?.getHttpServer();
    if (!http) return;
    const { path = '/api/ws', maxMessageBytes = 16 * 1024 } = this.options;
    this.io = new Server(http, {
      path,
      transports: ['websocket'],
      serveClient: false,
      maxHttpBufferSize: maxMessageBytes,
      allowRequest: (req, done) => {
        this.admit(req as AdmittedRequest).then(
          (ok) => done(null, ok),
          () => done(null, false),
        );
      },
    });
    for (const namespace of this.options.namespaces) this.open(namespace);
    this.unsubscribe = this.bus.subscribe<RealtimeMessage>(REALTIME_TOPIC, (message) => this.deliver(message));
    const every = this.options.recheckMs ?? 5 * 60_000;
    if (this.options.stillValid && every > 0) {
      this.timer = setInterval(() => void runTagged('realtime-recheck', () => this.recheck()), every);
      this.timer.unref();
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.unsubscribe?.();
    await this.io?.close();
    this.io = null;
  }

  /** Sockets this process holds (for tests and health). */
  count(namespace?: string): number {
    if (!this.io) return 0;
    return (namespace ? [namespace] : this.options.namespaces.map((n) => n.name)).reduce((sum, name) => sum + this.io!.of(`/${name}`).sockets.size, 0);
  }

  /** The upgrade request: an allowed origin and an unused ticket, whose session then rides on the request. */
  private async admit(req: AdmittedRequest): Promise<boolean> {
    const origins = this.options.origins;
    if (origins?.length && !origins.includes(String(req.headers.origin ?? ''))) return false;
    const ticket = new URL(req.url ?? '', 'http://x').searchParams.get('ticket');
    if (!ticket || ticket.length > 128) return false;
    const session = await this.store.takeTicket(ticket);
    if (!session) return false;
    req.realtime = session;
    return true;
  }

  private open(namespace: RealtimeNamespace): void {
    const nsp = this.io!.of(`/${namespace.name}`);
    const limit = this.options.maxSocketsPerUser ?? 20;
    nsp.use((socket, next) => {
      const session = (socket.request as AdmittedRequest).realtime;
      if (!session) return next(new Error('unauthorized'));
      const held = nsp.adapter.rooms.get(rooms.user(session.companyId, session.userId))?.size ?? 0;
      if (held >= limit) return next(new Error(ENDED.tooMany));
      socket.data.session = session;
      next();
    });
    nsp.on('connection', (socket) => this.connected(nsp, namespace, socket));
  }

  private connected(_nsp: Namespace, namespace: RealtimeNamespace, socket: Socket): void {
    const session = socket.data.session as RealtimeSession;
    void socket.join([
      rooms.company(session.companyId),
      rooms.user(session.companyId, session.userId),
      rooms.account(session.companyId, session.platformUserId),
      rooms.session(session.sessionKey),
      ...session.branchIds.map((id) => rooms.branch(session.companyId, id)),
      ...(namespace.rooms?.(session) ?? []),
    ]);
    const intents = namespace.intents ?? {};
    const limits = new RateLimit();
    const handle = { join: (room: string) => void socket.join(room), leave: (room: string) => void socket.leave(room), emit: (event: string, payload: unknown) => void socket.emit(event, payload) };
    socket.onAny((event: string, raw: unknown) => {
      const intent = Object.hasOwn(intents, event) ? intents[event] : undefined;
      if (!intent) return this.end(socket, ENDED.invalid);
      if (!limits.take(event, intent.perSecond ?? 5)) return this.end(socket, ENDED.rate);
      const message = intent.parse(raw);
      if (message === null) return this.end(socket, ENDED.invalid);
      Promise.resolve(intent.handle(session, message, handle)).catch((error: unknown) => this.logger.warn(`${namespace.name}/${event} failed: ${String(error)}`));
    });
  }

  private end(socket: Socket, reason: string): void {
    socket.emit('session.ended', { reason });
    socket.disconnect(true);
  }

  private deliver(message: RealtimeMessage): void {
    if (!this.io) return;
    if (message.kind === 'emit') {
      if (!this.options.namespaces.some((n) => n.name === message.namespace)) return;
      let target = this.io.of(`/${message.namespace}`).to(message.rooms);
      if (message.except?.length) target = target.except(message.except);
      target.emit(message.event, message.payload);
      return;
    }
    for (const namespace of this.options.namespaces) {
      for (const socket of this.socketsIn(namespace.name, message.rooms)) this.end(socket, message.reason);
    }
  }

  private socketsIn(namespace: string, names: readonly string[]): Socket[] {
    const nsp = this.io!.of(`/${namespace}`);
    const ids = new Set(names.flatMap((name) => [...(nsp.adapter.rooms.get(name) ?? [])]));
    return [...ids].map((id) => nsp.sockets.get(id)).filter((s): s is Socket => s !== undefined);
  }

  /** Every held sign-in checked once (not once per socket); those that ended close their sockets. */
  private async recheck(): Promise<void> {
    if (!this.io || !this.options.stillValid) return;
    const sessions = new Map<string, RealtimeSession>();
    for (const namespace of this.options.namespaces) {
      for (const socket of this.io.of(`/${namespace.name}`).sockets.values()) {
        const session = socket.data.session as RealtimeSession;
        sessions.set(session.sessionKey, session);
      }
    }
    for (const session of sessions.values()) {
      const valid = await this.options.stillValid(session).catch(() => true);
      if (!valid) this.deliver({ kind: 'end', rooms: [rooms.session(session.sessionKey)], reason: ENDED.expired });
    }
  }
}
