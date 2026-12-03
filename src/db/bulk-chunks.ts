import { Model } from 'sequelize';
import { Model as TypedModel } from 'sequelize-typescript';
import { noteBulkInsert } from './fresh-statistics.js';

/**
 * `Model.bulkCreate` in batches. One statement per call grows without bound with the rows (a voucher of
 * thousands of lines, thousands of generated labels): slow to build, heavy on memory, and Postgres refuses
 * more than 65,535 bind parameters in one statement. Every `bulkCreate` of more than `BULK_CHUNK` rows
 * runs as several statements of at most that many rows, in order, with the same options; the answer is
 * every created row, in the order given. Pass a transaction (as every ops write does) to keep it atomic.
 */
export const BULK_CHUNK = 1000;

type BulkCreate = (this: unknown, records: readonly object[], options?: object) => Promise<unknown[]>;

/** The batching wrapper around a `bulkCreate` (pure: testable without a database). */
export function chunkedBulkCreate(original: BulkCreate, size: number = BULK_CHUNK): BulkCreate {
  return async function (this: unknown, records, options) {
    if (!Array.isArray(records) || records.length <= size) return original.call(this, records, options);
    const created: unknown[] = [];
    for (let i = 0; i < records.length; i += size) created.push(...(await original.call(this, records.slice(i, i + size), options)));
    return created;
  };
}

let installed = false;

/**
 * Batches every model's `bulkCreate` (once per process; the framework installs it when it binds models). Both model
 * bases: sequelize's, and sequelize-typescript's, which copies each of sequelize's static methods when it loads (a
 * patch of sequelize's alone never reaches a typed model). A model goes through one of them only.
 */
export function installBulkCreateChunking(size: number = BULK_CHUNK): void {
  if (installed) return;
  installed = true;
  for (const base of [Model, TypedModel] as unknown as Array<{ bulkCreate: BulkCreate }>) base.bulkCreate = withInsertCount(chunkedBulkCreate(base.bulkCreate, size));
}

/** Each insert's rows counted on its transaction: a big one has its tables' statistics refreshed after commit (`fresh-statistics.ts`, when on). */
function withInsertCount(bulkCreate: BulkCreate): BulkCreate {
  return async function (this: unknown, records, options) {
    const created = await bulkCreate.call(this, records, options);
    noteBulkInsert(this as { getTableName(): unknown }, Array.isArray(records) ? records.length : 0, options as { transaction?: never });
    return created;
  };
}
