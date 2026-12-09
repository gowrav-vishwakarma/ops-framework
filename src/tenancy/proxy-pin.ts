/**
 * RDS Proxy pins a client session to one Postgres connection for the rest of that session once it sends a statement
 * over 16,384 bytes, and never shares that Postgres connection again until the client disconnects. Generated list and
 * report SQL (with its query tag) often passes that size, so every busy pool connection ends up holding its own
 * Postgres process. After such a statement the client is marked, and the pool's `validate` refuses it at the next
 * checkout: the pool closes it, ending the pinned session, and the proxy shares that Postgres connection again. The
 * mark is set a little under the limit; a false positive costs one reconnect to the proxy. Direct connections and
 * pgbouncer never pin, so they are never marked.
 */
export const PROXY_PIN_SQL_BYTES = 16_000;
const PINNED = Symbol('pinnedByRdsProxy');

type PooledClient = { _invalid?: boolean; _ending?: boolean; _closed?: boolean; [PINNED]?: boolean };

/** An RDS Proxy endpoint (`*.proxy-<id>.<region>.rds.amazonaws.com`). */
export function isRdsProxy(uri: string | undefined): boolean {
  return !!uri && /\.proxy-[a-z0-9]+\.[a-z0-9-]+\.rds\.amazonaws\.com/i.test(uri);
}

/** Sequelize `afterQuery` hook: marks the client that sent SQL large enough for the proxy to pin it. */
export function markIfPinnedByProxy(_options: unknown, query: { sql?: unknown; connection?: unknown }): void {
  if (typeof query?.sql !== 'string' || !query.connection || typeof query.connection !== 'object') return;
  // Bytes, not characters: the proxy counts the wire size.
  if (query.sql.length > PROXY_PIN_SQL_BYTES / 4 && Buffer.byteLength(query.sql, 'utf8') > PROXY_PIN_SQL_BYTES) (query.connection as PooledClient)[PINNED] = true;
}

/** Pool `validate`: Sequelize's own check (not invalid, not ending), and not closed or pinned by RDS Proxy. */
export function isReusableConnection(client: PooledClient | null | undefined): boolean {
  return !!client && !client._invalid && !client._ending && !client._closed && !client[PINNED];
}
