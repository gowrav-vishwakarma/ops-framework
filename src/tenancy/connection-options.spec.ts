import { describe, expect, it } from 'vitest';
import { connectionOptions, isPooler, UNSET_SEARCH_PATH } from './connection-registry.js';
import { isReusableConnection, PROXY_PIN_SQL_BYTES } from './proxy-pin.js';

describe('connection options', () => {
  it('sets the unusable search_path as a startup option on a direct connection', () => {
    const options = connectionOptions(5, 'postgres://u:p@localhost:5432/tms');
    expect(options.dialectOptions).toEqual({ options: `-c search_path=${UNSET_SEARCH_PATH}` });
  });

  it('sends no startup option to RDS Proxy (it refuses them) and uses SSL', () => {
    const uri = 'postgres://u:p@tms.proxy-abc123.ap-south-1.rds.amazonaws.com:5432/tms';
    expect(isPooler(uri)).toBe(true);
    expect(connectionOptions(5, uri).dialectOptions).toEqual({ ssl: { require: true, rejectUnauthorized: false } });
  });

  it('treats ?pooler=true (pgbouncer) as a pooler and keeps SSL for plain RDS', () => {
    expect(isPooler('postgres://u:p@bouncer:6432/tms?pooler=true')).toBe(true);
    const rds = connectionOptions(5, 'postgres://u:p@db.abc.ap-south-1.rds.amazonaws.com/tms');
    expect(rds.dialectOptions).toMatchObject({ options: `-c search_path=${UNSET_SEARCH_PATH}`, ssl: { require: true } });
  });
});

describe('RDS Proxy pinned connections (classic 7a9bb7385)', () => {
  const PROXY = 'postgres://u:p@ankpal.proxy-abc123.ap-south-1.rds.amazonaws.com:5432/db';
  const run = (uri: string, sql: string) => {
    const connection = {};
    const options = connectionOptions(5, uri) as { hooks?: { afterQuery?: (o: unknown, q: { sql: string; connection: object }) => void }; pool: { validate?: (c: object) => boolean } };
    options.hooks?.afterQuery?.({}, { sql, connection });
    return { connection, validate: options.pool.validate };
  };

  it('a proxy client that sent SQL over 16 KB is refused at its next checkout; ordinary SQL keeps it', () => {
    const long = run(PROXY, 'x'.repeat(PROXY_PIN_SQL_BYTES + 1));
    expect(long.validate!(long.connection)).toBe(false);
    const short = run(PROXY, 'SELECT 1');
    expect(short.validate!(short.connection)).toBe(true);
  });

  it('counts bytes, not characters', () => {
    // 6,000 three-byte characters = 18,000 bytes; 6,000 characters alone would pass.
    const { connection } = run(PROXY, `SELECT '${'€'.repeat(6000)}'`);
    expect(isReusableConnection(connection)).toBe(false);
  });

  it('direct connections and pgbouncer never pin: no hook, the default validate', () => {
    for (const uri of ['postgres://u:p@db.abc.ap-south-1.rds.amazonaws.com/db', 'postgres://u:p@bouncer:6432/db?pooler=true']) {
      const options = connectionOptions(5, uri) as { hooks?: unknown; pool: { validate?: unknown } };
      expect(options.hooks).toBeUndefined();
      expect(options.pool.validate).toBeUndefined();
    }
  });

  it("keeps Sequelize's own refusals: invalid, ending, closed, missing", () => {
    expect([{ _invalid: true }, { _ending: true }, { _closed: true }, undefined].map((c) => isReusableConnection(c))).toEqual([false, false, false, false]);
    expect(isReusableConnection({})).toBe(true);
  });
});
