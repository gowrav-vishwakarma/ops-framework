import { Logger } from '@nestjs/common';
import { QueryTypes, type Transaction } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';
import { currentTenant } from '../tenancy/context.js';

/**
 * Fresh statistics after a big bulk insert (`FrameworkOptions.statistics.afterBulkInsert`). Postgres plans a query
 * from each table's statistics, which `ANALYZE` refreshes (autovacuum: only after about a tenth of a table changed).
 * Right after an import into a young table they still say "about one row", and the planner picks nested loops that
 * visit every row once per row: a report over 1,000 lines took 177 s instead of 56 ms. So, once the transaction that
 * inserted the rows commits, a table is analyzed when, and only when:
 *
 * - the transaction inserted at least `minRows` rows into it (default 500): single saves never trigger it;
 * - those rows are at least `share` of what the table's statistics last counted (default 0.2): a big table that
 *   barely changed is left to autovacuum (pg_class.reltuples; never analyzed counts as empty);
 * - no pod analyzed that table in the last `throttleMs` (default 5 minutes; across pods with `redis`).
 *
 * It runs after commit, in the background (never in the request's time); `ANALYZE` blocks no read or write. It is the
 * tenant's: the table in its schema (shared, or the company's own) on its shard's connection, throttled per shard.
 */
export interface FreshStatisticsOptions {
  minRows?: number;
  share?: number;
  throttleMs?: number;
  /** Shared throttle across pods (`SET NX PX`); without it each pod keeps its own. */
  redis?: { url: string } | null;
  /** Before the throttle's Redis keys, as idempotency's (an environment sharing a Redis: QA, test runs). */
  prefix?: string;
}

/** Claims a table for `ms` (the first caller wins). */
export interface StatisticsThrottle {
  claim(key: string, ms: number): Promise<boolean>;
}

/** The Redis commands the shared throttle needs (ioredis's). */
export interface StatisticsRedis {
  set(key: string, value: string, px: 'PX', milliseconds: number, nx: 'NX'): Promise<'OK' | null>;
}

interface Resolved {
  minRows: number;
  share: number;
  throttleMs: number;
  throttle: StatisticsThrottle;
}

interface Inserted {
  /** The tenant's shard (its database) and schema (shared or the company's own). */
  dbKey: string;
  schema: string;
  table: string;
  rows: number;
}

const logger = new Logger('FreshStatistics');
let config: Resolved | null = null;
const byTransaction = new WeakMap<Transaction, Map<string, Inserted>>();
const running = new Set<Promise<void>>();

/** Whether a table that got `inserted` rows, last counted at `counted` (-1: never analyzed), is analyzed (pure). */
export function needsAnalyze(inserted: number, counted: number, options: Pick<Resolved, 'minRows' | 'share'>): boolean {
  return inserted >= options.minRows && inserted >= options.share * Math.max(counted, 0);
}

/** One pod's throttle: a table is claimed again only after `ms`. */
export function memoryThrottle(now: () => number = Date.now): StatisticsThrottle {
  const until = new Map<string, number>();
  return {
    claim: async (key, ms) => {
      if ((until.get(key) ?? 0) > now()) return false;
      until.set(key, now() + ms);
      return true;
    },
  };
}

/** Every pod's throttle in Redis (first `SET NX` wins); a Redis error lets the pod go on alone. */
export function redisThrottle(redis: StatisticsRedis, fallback: StatisticsThrottle = memoryThrottle(), prefix = ''): StatisticsThrottle {
  return {
    claim: async (key, ms) => {
      try {
        return (await redis.set(`${prefix}ops:analyze:${key}`, '1', 'PX', ms, 'NX')) === 'OK';
      } catch {
        return fallback.claim(key, ms);
      }
    },
  };
}

/** Turns it on (the framework, from its options); `null` turns it off. */
export function configureFreshStatistics(options: FreshStatisticsOptions | null | undefined, throttle: StatisticsThrottle = memoryThrottle()): void {
  config = options ? { minRows: options.minRows ?? 500, share: options.share ?? 0.2, throttleMs: options.throttleMs ?? 300_000, throttle } : null;
}

/** Waits for the refreshes started so far (tests, and a graceful shutdown). */
export async function statisticsSettled(): Promise<void> {
  while (running.size) await Promise.allSettled([...running]);
}

/** A bulk insert's rows, counted on its transaction (the outermost one: a savepoint commits with it). */
export function noteBulkInsert(model: { getTableName(): unknown }, rows: number, options: { transaction?: Transaction | null } | undefined): void {
  if (!config || !rows || !options?.transaction) return;
  const tenant = currentTenant();
  const named = model.getTableName() as string | { tableName: string; schema?: string };
  const table = typeof named === 'string' ? named : named.tableName;
  const schema = (typeof named === 'object' && named.schema) || tenant?.placement.schema;
  if (!schema || !tenant) return;
  let root = options.transaction as Transaction & { parent?: Transaction };
  while (root.parent) root = root.parent as Transaction & { parent?: Transaction };
  let tables = byTransaction.get(root);
  if (!tables) {
    tables = new Map();
    byTransaction.set(root, tables);
    const noted = tables;
    const db = tenant.sequelize;
    root.afterCommit(() => {
      const work = refresh(db, [...noted.values()]).finally(() => running.delete(work));
      running.add(work);
    });
  }
  // The shard too: two shards each have a shared schema of the same name.
  const key = `${tenant.placement.dbKey}:${schema}.${table}`;
  const entry = tables.get(key) ?? { dbKey: tenant.placement.dbKey, schema, table, rows: 0 };
  entry.rows += rows;
  tables.set(key, entry);
}

async function refresh(db: Sequelize, inserted: Inserted[]): Promise<void> {
  const settings = config;
  if (!settings) return;
  for (const entry of inserted) {
    if (entry.rows < settings.minRows) continue;
    try {
      const [row] = await db.query<{ counted: number }>(
        `SELECT c.reltuples::float AS counted FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = :schema AND c.relname = :table`,
        { replacements: { schema: entry.schema, table: entry.table }, type: QueryTypes.SELECT },
      );
      if (!row || !needsAnalyze(entry.rows, Number(row.counted), settings)) continue;
      if (!(await settings.throttle.claim(`${entry.dbKey}:${entry.schema}.${entry.table}`, settings.throttleMs))) continue;
      await db.query(`ANALYZE "${entry.schema.replace(/"/g, '""')}"."${entry.table.replace(/"/g, '""')}"`);
    } catch (error) {
      logger.warn(`ANALYZE ${entry.schema}.${entry.table} after a bulk insert failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
