import type { AuthUser } from '../auth/auth-user.js';
import type { RowWrite } from '../cache/cache-rules.js';

/**
 * Who a socket belongs to: taken from the signed-in request that asked for its ticket, kept on the server only.
 * `sessionKey` names the sign-in (a hash of its token) so a revoked sign-in closes exactly its sockets.
 */
export interface RealtimeSession {
  companyId: number;
  /** The company user (`AuthUser.id`). */
  userId: number;
  platformUserId: number;
  branchIds: number[];
  sessionKey: string;
  /** What the project's `extra` added at ticket time (its role, panel, …; shown to nobody; for its rooms and checks). */
  extra?: Record<string, unknown>;
}

/** A message a client may send on a namespace: its shape check and what it does. Anything else closes the socket. */
export interface RealtimeIntent<T = unknown> {
  /** Answers the message when it has the expected shape, else null (the socket is closed). */
  parse(raw: unknown): T | null;
  /** Messages per second one socket may send of this kind (default 5); over it the socket is closed. */
  perSecond?: number;
  handle(session: RealtimeSession, message: T, socket: RealtimeSocket): void | Promise<void>;
}

/** What an intent's handler may do with its socket: join or leave rooms the server names, answer it. */
export interface RealtimeSocket {
  join(room: string): void;
  leave(room: string): void;
  emit(event: string, payload: unknown): void;
}

/**
 * A path of the realtime server (`/ws-session`): its own allowed client messages and rooms. Every socket joins its
 * company's, its user's and each of its branches' rooms; `rooms` adds more.
 */
export interface RealtimeNamespace {
  /** `ws-session`: becomes the socket.io namespace `/ws-session`. */
  name: string;
  /** What it carries (shown in the generated list). */
  description: string;
  intents?: Record<string, RealtimeIntent<any>>;
  rooms?(session: RealtimeSession): string[];
}

/** One committed change a change rule reports: kept in the company's change log and sent to its users. */
export interface CompanyChange {
  version: number;
  rule: string;
  /** The rule's level for this change (project words: `silent`, `inform`, `reselect`). */
  level: string;
  /** Changed paths, as `Model.path` (`CompanySettings.accountSettings.allowBranchWiseAccount`), or `Model` alone. */
  paths: string[];
  /** The company user who saved it, when a request did. */
  by?: number;
  at: string;
}

/**
 * Models whose committed writes change what signed-in users of the company hold (settings, permissions): each
 * transaction bumps the company's version once, logs the change and sends `event` on `namespace` to the company.
 */
export interface RealtimeChangeRule {
  id: string;
  models: readonly string[];
  companyOf?(row: Record<string, unknown>, model: string): number | null | undefined;
  /** Default `ws-company`. */
  namespace?: string;
  /** Default `company.changed`. */
  event?: string;
  /** The level of a change from its paths (default `inform`). */
  level?(paths: readonly string[], rows: readonly RowWrite[]): string;
  /** More work once the change is logged (the project ends sessions for a `reselect`). */
  after?(change: CompanyChange & { companyId: number }, get: <T>(token: unknown) => T): Promise<void> | void;
}

export interface RealtimeOptions {
  /** The socket server's HTTP path (default `/api/ws`, so it shares the API's proxy rule). */
  path?: string;
  namespaces: readonly RealtimeNamespace[];
  /** Origins allowed to connect (default: any; set it in production). */
  origins?: readonly string[];
  /** A ticket's life (default 30 s). */
  ticketTtlMs?: number;
  /** Sockets one user may hold in one company on one process (default 20). */
  maxSocketsPerUser?: number;
  /** Largest client message in bytes (default 16 KB). */
  maxMessageBytes?: number;
  /** How often every socket's sign-in is checked again (default 5 min); revocations close sockets at once anyway. */
  recheckMs?: number;
  /** Whether a socket's sign-in still holds (the project's session store); false closes the socket. */
  stillValid?(session: RealtimeSession): Promise<boolean>;
  /** Project facts kept on the session at ticket time. */
  extra?(user: AuthUser): Record<string, unknown>;
  changeRules?: readonly RealtimeChangeRule[];
  /** Changes kept per company for clients that were away (default 50, for 7 days). */
  changeLog?: { size?: number; ttlSeconds?: number };
  /** Redis key prefix (default `ops:rt:`). */
  prefix?: string;
}

export const REALTIME_OPTIONS = Symbol('REALTIME_OPTIONS');

/** Rooms every socket joins; emit to these names. */
export const rooms = {
  company: (companyId: number) => `c:${companyId}`,
  user: (companyId: number, userId: number) => `c:${companyId}:u:${userId}`,
  /** The control-plane identity (`platformUserId`) in one company: every sign-in of that person there. */
  account: (companyId: number, platformUserId: number) => `c:${companyId}:a:${platformUserId}`,
  branch: (companyId: number, branchId: number) => `c:${companyId}:b:${branchId}`,
  session: (sessionKey: string) => `s:${sessionKey}`,
};

/** The response header carrying the company's version (desk compares it with what it loaded). */
export const COMPANY_VERSION_HEADER = 'X-Company-Version';
