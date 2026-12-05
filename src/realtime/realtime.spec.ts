import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Transaction } from 'sequelize';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CacheRules } from '../cache/cache-rules.js';
import { ClusterBus, LocalBus } from '../cluster/cluster-bus.js';
import { FRAMEWORK_OPTIONS } from '../options.js';
import { CompanyVersions } from './company-versions.js';
import { RealtimeModule } from './realtime.module.js';
import { RealtimeServer } from './realtime.server.js';
import { Realtime, realtimeSessionKey } from './realtime.service.js';
import { COMPANY_VERSION_HEADER, type RealtimeOptions, type RealtimeSession } from './realtime.types.js';

@Global()
@Module({
  providers: [{ provide: FRAMEWORK_OPTIONS, useValue: {} }, { provide: ClusterBus, useValue: new LocalBus() }, CacheRules],
  exports: [FRAMEWORK_OPTIONS, ClusterBus, CacheRules],
})
class FakeFramework {}

/** Sign-ins the session store still holds (`stillValid`). */
const valid = new Set<string>();
const ORIGIN = 'http://desk.test';
const options: RealtimeOptions = {
  origins: [ORIGIN],
  namespaces: [
    { name: 'ws-company', description: 'company changes' },
    {
      name: 'ws-presence',
      description: 'who is where',
      intents: {
        'page.open': {
          parse: (raw) => (raw && typeof raw === 'object' && typeof (raw as { page?: unknown }).page === 'string' && (raw as { page: string }).page.length <= 40 ? (raw as { page: string }) : null),
          perSecond: 2,
          handle: (session, message, socket) => socket.emit('page.seen', { page: message.page, by: session.userId }),
        },
      },
    },
  ],
  stillValid: async (session: RealtimeSession) => valid.has(session.sessionKey),
  changeRules: [{ id: 'settings', models: ['CompanySettings'], level: (paths) => (paths.some((p) => p.startsWith('CompanySettings.accountSettings')) ? 'reselect' : 'inform') }],
};

let app: INestApplication;
let base: string;
const opened: Socket[] = [];

/** A company user's request: the framework's sign-in guard would set `req.user`; here a header does. */
async function ticket(user: { companyId: number; id: number; branchIds?: number[] }, token = `token-${user.companyId}-${user.id}-${Math.random()}`) {
  valid.add(realtimeSessionKey(token));
  const res = await fetch(`${base}/realtime/ticket`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-user': JSON.stringify({ platformUserId: user.id, branchIds: [], ...user }) } });
  return { body: (await res.json()) as { ticket: string; path: string; version: number }, token, header: res.headers.get(COMPANY_VERSION_HEADER) };
}

function connect(namespace: string, ticketValue: string | undefined, origin = ORIGIN): Promise<Socket> {
  const socket = io(`${base}/${namespace}`, { path: '/api/ws', transports: ['websocket'], query: ticketValue ? { ticket: ticketValue } : {}, extraHeaders: { origin }, reconnection: false, forceNew: true });
  opened.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

const next = <T>(socket: Socket, event: string, ms = 1500) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event}`)), ms);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
const nothing = (socket: Socket, event: string, ms = 300) =>
  new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(true), ms);
    socket.once(event, () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
const closed = (socket: Socket) => new Promise<void>((resolve) => (socket.disconnected ? resolve() : socket.once('disconnect', () => resolve())));

beforeAll(async () => {
  const module = await Test.createTestingModule({ imports: [FakeFramework, RealtimeModule.forRoot(options)] }).compile();
  app = module.createNestApplication();
  app.use((req: { headers: Record<string, string>; user?: unknown }, _res: unknown, done: () => void) => {
    if (req.headers['x-user']) req.user = JSON.parse(req.headers['x-user']);
    done();
  });
  await app.listen(0);
  const address = app.getHttpServer().address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  opened.forEach((s) => s.close());
  await app.close();
});

describe('realtime: admission', () => {
  it('needs a ticket from a company sign-in; a ticket opens one connection only; a foreign origin is refused', async () => {
    await expect(connect('ws-company', undefined)).rejects.toBeTruthy();
    await expect(connect('ws-company', 'made-up')).rejects.toBeTruthy();
    const refused = await fetch(`${base}/realtime/ticket`, { method: 'POST' });
    expect(refused.status).toBe(403);

    const { body } = await ticket({ companyId: 1, id: 10 });
    expect(body).toMatchObject({ path: '/api/ws', version: 0 });
    const socket = await connect('ws-company', body.ticket);
    expect(socket.connected).toBe(true);
    await expect(connect('ws-company', body.ticket)).rejects.toBeTruthy();

    const other = await ticket({ companyId: 1, id: 10 });
    await expect(connect('ws-company', other.body.ticket, 'http://evil.test')).rejects.toBeTruthy();
  });
});

describe('realtime: delivery', () => {
  it("a company's message reaches only its own users; to users, to branches and except work; any process may send", async () => {
    const realtime = app.get(Realtime);
    const a1 = await connect('ws-company', (await ticket({ companyId: 2, id: 1, branchIds: [5] })).body.ticket);
    const a2 = await connect('ws-company', (await ticket({ companyId: 2, id: 2, branchIds: [6] })).body.ticket);
    const b1 = await connect('ws-company', (await ticket({ companyId: 3, id: 1, branchIds: [5] })).body.ticket);

    const heard = [next(a1, 'company.changed'), next(a2, 'company.changed')];
    const quietB = nothing(b1, 'company.changed');
    await realtime.toCompany(2, 'ws-company', 'company.changed', { n: 1 });
    expect(await Promise.all(heard)).toEqual([{ n: 1 }, { n: 1 }]);
    expect(await quietB).toBe(true);

    const toUser = next(a2, 'note');
    const notA1 = nothing(a1, 'note');
    await realtime.toUsers(2, [2], 'ws-company', 'note', 'hi');
    expect(await toUser).toBe('hi');
    expect(await notA1).toBe(true);

    const branch = next(a1, 'branch');
    const notOtherCompanyBranch = nothing(b1, 'branch');
    await realtime.toBranches(2, [5], 'ws-company', 'branch', 'b5');
    expect(await branch).toBe('b5');
    expect(await notOtherCompanyBranch).toBe(true);

    const notActor = nothing(a1, 'saved');
    const others = next(a2, 'saved');
    await realtime.toCompany(2, 'ws-company', 'saved', 1, { exceptUser: 1 });
    expect(await others).toBe(1);
    expect(await notActor).toBe(true);
  });
});

describe('realtime: client messages', () => {
  it('a declared message of the right shape is handled; a wrong shape, an unknown one or too many close the socket', async () => {
    const s1 = await connect('ws-presence', (await ticket({ companyId: 4, id: 1 })).body.ticket);
    const seen = next<{ page: string; by: number }>(s1, 'page.seen');
    s1.emit('page.open', { page: 'sales-invoice' });
    expect(await seen).toEqual({ page: 'sales-invoice', by: 1 });

    const s2 = await connect('ws-presence', (await ticket({ companyId: 4, id: 2 })).body.ticket);
    const ended = next<{ reason: string }>(s2, 'session.ended');
    s2.emit('page.open', { page: 7 });
    expect(await ended).toEqual({ reason: 'invalid-message' });
    await closed(s2);

    const s3 = await connect('ws-company', (await ticket({ companyId: 4, id: 3 })).body.ticket);
    const unknown = next<{ reason: string }>(s3, 'session.ended');
    s3.emit('company.changed', { forged: true });
    expect(await unknown).toEqual({ reason: 'invalid-message' });

    const s4 = await connect('ws-presence', (await ticket({ companyId: 4, id: 4 })).body.ticket);
    const flood = next<{ reason: string }>(s4, 'session.ended');
    for (let i = 0; i < 5; i++) s4.emit('page.open', { page: 'p' });
    expect(await flood).toEqual({ reason: 'too-many-messages' });
  });
});

describe('realtime: ended sign-ins', () => {
  it("ending a user's sessions closes their sockets at once (with the reason); a recheck closes sign-ins the store no longer holds", async () => {
    const realtime = app.get(Realtime);
    const user = await connect('ws-company', (await ticket({ companyId: 5, id: 1 })).body.ticket);
    const colleague = await connect('ws-company', (await ticket({ companyId: 5, id: 2 })).body.ticket);
    const ended = next<{ reason: string }>(user, 'session.ended');
    await realtime.endSessions({ companyId: 5, userIds: [1] }, 'removed');
    expect(await ended).toEqual({ reason: 'removed' });
    await closed(user);
    expect(colleague.connected).toBe(true);

    // By the platform identity (every sign-in of that person in the company).
    const byAccount = await connect('ws-company', (await ticket({ companyId: 5, id: 4, platformUserId: 40 } as never)).body.ticket);
    const accountEnded = next<{ reason: string }>(byAccount, 'session.ended');
    await realtime.endSessions({ companyId: 5, platformUserIds: [40] }, 'revoked');
    expect(await accountEnded).toEqual({ reason: 'revoked' });
    expect(colleague.connected).toBe(true);

    const signed = await ticket({ companyId: 5, id: 3 });
    const socket = await connect('ws-company', signed.body.ticket);
    valid.delete(realtimeSessionKey(signed.token));
    const expired = next<{ reason: string }>(socket, 'session.ended');
    await (app.get(RealtimeServer) as unknown as { recheck(): Promise<void> }).recheck();
    expect(await expired).toEqual({ reason: 'session-expired' });
    expect(colleague.connected).toBe(true);
  });
});

describe('realtime: change rules and the company version', () => {
  it('a committed settings write raises the version once, logs its paths and level, tells the company; responses carry the version', async () => {
    const socket = await connect('ws-company', (await ticket({ companyId: 6, id: 1 })).body.ticket);
    const hooks: Array<() => unknown> = [];
    const t = { afterCommit: (fn: () => unknown) => hooks.push(fn) } as unknown as Transaction;
    const settings = (paths: Record<string, [unknown, unknown]>) =>
      ({
        get: (key?: unknown) => (typeof key === 'string' ? paths[key]![1] : { id: 1, companyId: 6 }),
        changed: () => Object.keys(paths),
        previous: (key: string) => paths[key]![0],
        constructor: { primaryKeyAttribute: 'id' },
      }) as never;
    const rules = app.get(CacheRules);
    rules.written('CompanySettings', [settings({ itemSettings: [{ batch: false }, { batch: true }] })], t, undefined, 'update');
    rules.written('CompanySettings', [settings({ itemSettings: [{ size: 1 }, { size: 1 }] })], t, undefined, 'update');
    const heard = next<{ version: number; level: string; paths: string[] }>(socket, 'company.changed');
    for (const fn of hooks) await fn();
    expect(await heard).toMatchObject({ version: 1, rule: 'settings', level: 'inform', paths: ['CompanySettings.itemSettings.batch'] });

    const t2hooks: Array<() => unknown> = [];
    const t2 = { afterCommit: (fn: () => unknown) => t2hooks.push(fn) } as unknown as Transaction;
    rules.written('CompanySettings', [settings({ accountSettings: [{ branchWise: false }, { branchWise: true }] })], t2, undefined, 'update');
    const second = next<{ version: number; level: string }>(socket, 'company.changed');
    for (const fn of t2hooks) await fn();
    expect(await second).toMatchObject({ version: 2, level: 'reselect' });

    // An update that changed nothing is no change: no version, no message.
    const quiet = nothing(socket, 'company.changed');
    const t3hooks: Array<() => unknown> = [];
    rules.written('CompanySettings', [settings({ itemSettings: [{ a: 1 }, { a: '1' }] })], { afterCommit: (fn: () => unknown) => t3hooks.push(fn) } as never, undefined, 'update');
    for (const fn of t3hooks) await fn();
    expect(await quiet).toBe(true);

    const { header } = await ticket({ companyId: 6, id: 1 });
    expect(header).toBe('2');
    const changes = await app.get(CompanyVersions).since(6, 1);
    expect(changes).toMatchObject({ version: 2, complete: true, changes: [{ version: 2, level: 'reselect', paths: ['CompanySettings.accountSettings.branchWise'] }] });
    expect(await app.get(CompanyVersions).since(6, 0)).toMatchObject({ complete: true });
  });
});
