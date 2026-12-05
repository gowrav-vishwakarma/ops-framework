import { describe, expect, it, vi } from 'vitest';
import type { Transaction } from 'sequelize';
import { DataTypes, Model, Sequelize } from 'sequelize';
import { CacheRules, installCacheRuleHooks, type CacheRule } from './cache-rules.js';

function rules(list: CacheRule[]) {
  const service = new CacheRules({ get: (token: unknown) => token } as never, { cacheRules: list } as never);
  return service;
}

function transaction(parent?: Transaction) {
  const hooks: Array<() => unknown> = [];
  const t = { parent, afterCommit: (fn: () => unknown) => hooks.push(fn) } as unknown as Transaction;
  return { t, commit: async () => { for (const fn of hooks) await fn(); }, hooks };
}

const row = (data: Record<string, unknown>) => ({ get: () => data }) as never;

describe('cache rules', () => {
  it('clears once after commit, with every company the transaction touched (savepoints follow the outer transaction)', async () => {
    const clear = vi.fn();
    const service = rules([{ id: 'ctx', models: ['Series', 'Branch'], clear }]);
    const outer = transaction();
    const inner = transaction(outer.t);
    service.written('Series', [row({ companyId: 3 }), row({ companyId: 3 })], outer.t);
    service.written('Branch', [row({ companyId: 4 })], inner.t);
    expect(inner.hooks).toHaveLength(0);
    expect(clear).not.toHaveBeenCalled();
    await outer.commit();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear.mock.calls[0]![0]).toEqual([3, 4]);
  });

  it('a bulk statement names its company by its condition; an unwatched model is ignored; a rule may say where the company is', async () => {
    const clear = vi.fn();
    const own = vi.fn();
    const service = rules([
      { id: 'ctx', models: ['Series'], clear },
      { id: 'company', models: ['AnkpalCompany'], companyOf: (r) => r.id as number, clear: own },
    ]);
    const { t, commit } = transaction();
    service.written('Series', [], t, { companyId: 9, isActive: true });
    service.written('AnkpalCompany', [row({ id: 12 })], t);
    expect(service.watches('Product')).toBe(false);
    await commit();
    expect(clear.mock.calls[0]![0]).toEqual([9]);
    expect(own.mock.calls[0]![0]).toEqual([12]);
  });

  it('without a transaction clears on the next tick; a failing rule is logged, not thrown', async () => {
    const clear = vi.fn((_companies: readonly number[]) => Promise.reject(new Error('redis down')));
    const service = rules([{ id: 'ctx', models: ['Series'], clear }]);
    service.written('Series', [row({ companyId: 5 })], undefined);
    service.written('Series', [row({ companyId: 6 })], undefined);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear.mock.calls[0]![0]).toEqual([5, 6]);
  });

  it('a rule with details gets each row: create and delete by id, an update with its changed paths into JSON columns', async () => {
    const run = vi.fn();
    const service = new CacheRules({ get: (token: unknown) => token } as never, {} as never);
    service.register({ id: 'changes', models: ['CompanySettings', 'Series'], details: true, run });
    const updated = {
      get: (key?: unknown) => (typeof key === 'string' ? { branchWise: true, places: 2 } : { id: 1, companyId: 3 }),
      changed: () => ['accountSettings'],
      previous: () => ({ branchWise: false, places: 2 }),
      constructor: { primaryKeyAttribute: 'id' },
    } as never;
    const { t, commit } = transaction();
    service.written('CompanySettings', [updated], t, undefined, 'update');
    service.written('Series', [row({ id: 8, companyId: 3 })], t, undefined, 'delete');
    service.written('Series', [], t, { companyId: 4 }, 'update');
    await commit();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toEqual([
      { companyId: 3, rows: [{ model: 'CompanySettings', id: 1, op: 'update', paths: ['accountSettings.branchWise'] }, { model: 'Series', id: 8, op: 'delete' }] },
      { companyId: 4, rows: [{ model: 'Series', op: 'update' }] },
    ]);
  });

  it('a JSON column set twice before its save (sent, then merged) still reports only what differs from the row as read', async () => {
    const sequelize = new Sequelize('postgres://offline/none', { logging: false });
    class Settings extends Model {}
    Settings.init({ id: { type: DataTypes.INTEGER, primaryKey: true }, companyId: DataTypes.INTEGER, itemSettings: DataTypes.JSONB }, { sequelize, modelName: 'Settings' });
    installCacheRuleHooks(Settings as never);
    const hooks = Settings as unknown as { runHooks(name: string, ...args: unknown[]): Promise<void> };
    const run = vi.fn();
    const service = new CacheRules({ get: (token: unknown) => token } as never, {} as never);
    service.onModuleInit();
    service.register({ id: 'changes', models: ['Settings'], details: true, run });
    const row = Settings.build({ id: 1, companyId: 3, itemSettings: { qty: 2, rate: 2, batch: false } }, { isNewRecord: false });
    // An included row (a model instance) rides on the read: only the row's own attributes are copied.
    (row as unknown as { dataValues: Record<string, unknown> }).dataValues.partner = Settings.build({ id: 9 });
    await hooks.runHooks('afterFind', [row], {});
    row.set('itemSettings', { qty: 3 });
    row.set('itemSettings', { qty: 3, rate: 2, batch: false });
    const { t, commit } = transaction();
    await hooks.runHooks('afterUpdate', row, { transaction: t });
    await commit();
    expect(run.mock.calls[0]![0]).toEqual([{ companyId: 3, rows: [{ model: 'Settings', id: 1, op: 'update', paths: ['itemSettings.qty'] }] }]);
    await sequelize.close();
  });
});

