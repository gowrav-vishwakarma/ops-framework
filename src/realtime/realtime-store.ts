import type { Redis } from 'ioredis';
import type { CompanyChange, RealtimeSession } from './realtime.types.js';

/**
 * What the realtime module keeps between requests and processes: one-time tickets, each company's version and its
 * latest changes. Redis when the deployment has one (every process sees the same), else this process's memory.
 */
export interface RealtimeStore {
  putTicket(ticket: string, session: RealtimeSession, ttlMs: number): Promise<void>;
  /** The ticket's session, once: a second take answers null. */
  takeTicket(ticket: string): Promise<RealtimeSession | null>;
  /** Raises the company's version by one and logs `change` under it; answers the new version. */
  record(companyId: number, change: Omit<CompanyChange, 'version'>): Promise<number>;
  version(companyId: number): Promise<number>;
  /** Changes after `since`, oldest first; `complete` is false when the log no longer reaches back that far. */
  changesSince(companyId: number, since: number): Promise<{ version: number; changes: CompanyChange[]; complete: boolean }>;
}

const sinceOf = (log: CompanyChange[], version: number, since: number) => {
  const changes = log.filter((c) => c.version > since).sort((a, b) => a.version - b.version);
  // Complete when the log holds every version after `since` (nothing dropped off its end).
  return { version, changes, complete: since >= version || changes[0]?.version === since + 1 };
};

export class RedisRealtimeStore implements RealtimeStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
    private readonly log: { size: number; ttlSeconds: number },
  ) {}

  async putTicket(ticket: string, session: RealtimeSession, ttlMs: number): Promise<void> {
    await this.redis.set(`${this.prefix}t:${ticket}`, JSON.stringify(session), 'PX', ttlMs);
  }

  async takeTicket(ticket: string): Promise<RealtimeSession | null> {
    const raw = await this.redis.getdel(`${this.prefix}t:${ticket}`);
    return raw ? (JSON.parse(raw) as RealtimeSession) : null;
  }

  async record(companyId: number, change: Omit<CompanyChange, 'version'>): Promise<number> {
    const version = await this.redis.incr(`${this.prefix}c:${companyId}:v`);
    const key = `${this.prefix}c:${companyId}:log`;
    await this.redis.multi().lpush(key, JSON.stringify({ ...change, version })).ltrim(key, 0, this.log.size - 1).expire(key, this.log.ttlSeconds).exec();
    return version;
  }

  async version(companyId: number): Promise<number> {
    return Number((await this.redis.get(`${this.prefix}c:${companyId}:v`)) ?? 0);
  }

  async changesSince(companyId: number, since: number) {
    const [version, raw] = await Promise.all([this.version(companyId), this.redis.lrange(`${this.prefix}c:${companyId}:log`, 0, -1)]);
    return sinceOf(raw.map((r) => JSON.parse(r) as CompanyChange), version, since);
  }
}

export class MemoryRealtimeStore implements RealtimeStore {
  private readonly tickets = new Map<string, { session: RealtimeSession; until: number }>();
  private readonly versions = new Map<number, number>();
  private readonly logs = new Map<number, CompanyChange[]>();

  constructor(private readonly size = 50) {}

  async putTicket(ticket: string, session: RealtimeSession, ttlMs: number): Promise<void> {
    this.tickets.set(ticket, { session, until: Date.now() + ttlMs });
  }

  async takeTicket(ticket: string): Promise<RealtimeSession | null> {
    const entry = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    for (const [key, value] of this.tickets) if (value.until < Date.now()) this.tickets.delete(key);
    return entry && entry.until >= Date.now() ? entry.session : null;
  }

  async record(companyId: number, change: Omit<CompanyChange, 'version'>): Promise<number> {
    const version = (this.versions.get(companyId) ?? 0) + 1;
    this.versions.set(companyId, version);
    this.logs.set(companyId, [{ ...change, version }, ...(this.logs.get(companyId) ?? [])].slice(0, this.size));
    return version;
  }

  async version(companyId: number): Promise<number> {
    return this.versions.get(companyId) ?? 0;
  }

  async changesSince(companyId: number, since: number) {
    return sinceOf(this.logs.get(companyId) ?? [], this.versions.get(companyId) ?? 0, since);
  }
}
