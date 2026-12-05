import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Transaction } from 'sequelize';
import type { Model, ModelCtor } from 'sequelize-typescript';
import { FRAMEWORK_OPTIONS, type FrameworkOptions } from '../options.js';
import { currentTenant } from '../tenancy/context.js';
import { PARTITION } from '../tenancy/partition.js';
import { changedPaths } from './json-paths.js';

/**
 * A cache the project keeps of database rows (a company's context in Redis, a permission set in memory) and the models
 * whose writes make it stale. The framework watches those models: after the transaction that wrote them commits (at
 * once for a write without one), `clear` runs once with every company the transaction touched. Only caches the reader
 * rebuilds from the database on a miss belong here: a signed-in session is not a cache (dropping it signs the user
 * out), so revoking one stays an explicit step of the action that means it.
 */
export interface CacheRule {
  /** Names it in logs: `company-context`. */
  id: string;
  /** Model names (tenant or control) whose create, update, upsert or delete makes the cache stale. */
  models: readonly string[];
  /** The company a written row belongs to; default its partition field, else the request's company. */
  companyOf?(row: Record<string, unknown>, model: string): number | null | undefined;
  /** Drops the cache for these companies; `get` resolves the project's services. A failure is logged, never thrown. */
  clear(companyIds: readonly number[], get: <T>(token: unknown) => T): Promise<void> | void;
}

/** One row a watched write touched, for a rule that asks for details (`WriteRule.details`). */
export interface RowWrite {
  model: string;
  /** The row's primary key, when the write named a row (a bulk statement without per-row hooks does not). */
  id?: unknown;
  op: 'create' | 'update' | 'delete';
  /** An update's changed attributes as dotted paths, into JSON columns (`accountSettings.allowBranchWiseAccount`). */
  paths?: string[];
}

/** What one committed transaction wrote for one company, for a write rule. */
export interface CompanyWrites {
  companyId: number;
  /** Filled only for a rule with `details`. */
  rows: RowWrite[];
}

/**
 * Work that follows committed writes of some models, once per transaction: a cache rule clears a cache; the realtime
 * module's change rules bump the company's version and tell its signed-in users. Registered by framework modules
 * (`CacheRules.register`); projects declare cache rules in the options.
 */
export interface WriteRule {
  id: string;
  models: readonly string[];
  companyOf?(row: Record<string, unknown>, model: string): number | null | undefined;
  /** Collect each row's id, operation and changed paths (costs a diff per updated row). */
  details?: boolean;
  run(writes: readonly CompanyWrites[], get: <T>(token: unknown) => T): Promise<void> | void;
}

type Pending = Map<WriteRule, Map<number, RowWrite[]>>;

const PENDING = new WeakMap<Transaction, Pending>();

/** The outermost transaction: a savepoint's work is kept only when the outer one commits. */
function root(t: Transaction): Transaction {
  let current = t as Transaction & { parent?: Transaction };
  while (current.parent) current = current.parent as Transaction & { parent?: Transaction };
  return current;
}

const asWriteRule = (rule: CacheRule): WriteRule => ({
  id: rule.id,
  models: rule.models,
  ...(rule.companyOf ? { companyOf: rule.companyOf } : {}),
  run: (writes, get) => rule.clear(writes.map((w) => w.companyId), get),
});

/** Runs the project's cache rules and the framework's write rules after the writes they watch (`options.cacheRules`). */
@Injectable()
export class CacheRules implements OnModuleInit {
  private static current: CacheRules | undefined;
  private readonly logger = new Logger(CacheRules.name);
  private readonly byModel = new Map<string, WriteRule[]>();
  /** Writes without a transaction: run together on the next tick (a bulk statement fires once per row). */
  private loose: Pending | null = null;

  constructor(
    private readonly moduleRef: ModuleRef,
    @Optional() @Inject(FRAMEWORK_OPTIONS) options?: FrameworkOptions,
  ) {
    for (const rule of options?.cacheRules ?? []) this.register(asWriteRule(rule));
  }

  onModuleInit(): void {
    CacheRules.current = this;
  }

  static get instance(): CacheRules | undefined {
    return CacheRules.current;
  }

  /** Adds a rule (a framework module's, at its init). */
  register(rule: WriteRule): void {
    for (const model of rule.models) this.byModel.set(model, [...(this.byModel.get(model) ?? []), rule]);
  }

  watches(model: string): boolean {
    return this.byModel.has(model);
  }

  /** Whether a rule wants `model`'s rows in detail (its rows then keep a copy of their values as read). */
  wantsDetails(model: string): boolean {
    return this.byModel.get(model)?.some((rule) => rule.details === true) ?? false;
  }

  /** Rows of `model` were written (in `t` when given); `op` and the rows' changes feed rules that ask for details. */
  written(model: string, rows: readonly Model[], t: Transaction | undefined, where?: unknown, op: RowWrite['op'] = 'update'): void {
    const rules = this.byModel.get(model);
    if (!rules) return;
    const pending = this.pendingFor(t);
    const fromWhere = companyIn(where);
    const request = Number(currentTenant()?.ref.companyId);
    for (const rule of rules) {
      const companies = pending.get(rule) ?? new Map<number, RowWrite[]>();
      pending.set(rule, companies);
      const add = (id: unknown, write: RowWrite | null) => {
        const company = Number(id ?? request);
        if (!Number.isInteger(company) || company <= 0) return;
        const list = companies.get(company) ?? [];
        if (write) list.push(write);
        companies.set(company, list);
      };
      // A bulk update or delete without per-row hooks: the company its condition names, else the request's.
      if (!rows.length) add(fromWhere, rule.details ? { model, op } : null);
      for (const row of rows) add(companyOfRow(rule, model, row), rule.details ? rowWrite(model, row, op) : null);
    }
  }

  private pendingFor(t: Transaction | undefined): Pending {
    if (!t) {
      if (!this.loose) {
        this.loose = new Map();
        setImmediate(() => {
          const work = this.loose;
          this.loose = null;
          if (work) void this.flush(work);
        });
      }
      return this.loose;
    }
    const outer = root(t);
    let pending = PENDING.get(outer);
    if (!pending) {
      pending = new Map();
      PENDING.set(outer, pending);
      const work = pending;
      outer.afterCommit(() => this.flush(work));
    }
    return pending;
  }

  private async flush(pending: Pending): Promise<void> {
    const get = <T>(token: unknown) => this.moduleRef.get<T>(token as never, { strict: false });
    await Promise.all(
      [...pending].map(async ([rule, companies]) => {
        if (companies.size === 0) return;
        try {
          await rule.run([...companies].map(([companyId, rows]) => ({ companyId, rows })), get);
        } catch (error) {
          this.logger.warn(`Write rule ${rule.id} failed for companies ${[...companies.keys()].join(', ')}: ${String(error)}`);
        }
      }),
    );
  }
}

function companyOfRow(rule: WriteRule, model: string, row: Model): unknown {
  const plain = (row.get?.({ plain: true }) ?? row) as Record<string, unknown>;
  return rule.companyOf ? rule.companyOf(plain, model) : plain[PARTITION.field];
}

/** The values a row was read with (models a details rule watches): Sequelize's `previous()` is only the value before the last `set`. */
const AS_READ = Symbol('framework:as-read');
type Tracked = Model & { [AS_READ]?: Record<string, unknown>; dataValues: Record<string, unknown> };

/** A copy of the row's own attributes (never its included rows); a value it cannot copy is left out, never thrown. */
function keepAsRead(row: Tracked): void {
  const attributes = (row.constructor as { rawAttributes?: Record<string, unknown> }).rawAttributes ?? {};
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(attributes)) {
    if (!(key in row.dataValues)) continue;
    const value = row.dataValues[key];
    try {
      copy[key] = value instanceof Date ? new Date(value) : value !== null && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
    } catch {
      /* not copyable: its update falls back to previous() */
    }
  }
  row[AS_READ] = copy;
}

/** A row's id and, for an update, its changed attributes (into JSON columns) against the values it was read with. */
function rowWrite(model: string, row: Model, op: RowWrite['op']): RowWrite {
  const record = row as Tracked & { changed?: () => string[] | false; previous?: (key: string) => unknown; get: (key: string) => unknown };
  const pk = (row.constructor as { primaryKeyAttribute?: string }).primaryKeyAttribute ?? 'id';
  const id = ((record.get?.({ plain: true } as never) ?? record) as Record<string, unknown>)[pk];
  if (op !== 'update' || typeof record.changed !== 'function') return { model, id, op };
  const fields = record.changed() || [];
  const read = record[AS_READ];
  const before = (field: string) => (read && field in read ? read[field] : record.previous?.(field));
  const paths = fields.flatMap((field) => changedPaths(before(field), record.get(field), field));
  // A later save of the same row compares with what this one stored.
  if (read) keepAsRead(record);
  return { model, id, op, paths };
}

/** The company a bulk update or delete names in its condition (`{ companyId: 7, … }`), when it names one. */
function companyIn(where: unknown): number | null {
  if (!where || typeof where !== 'object') return null;
  const value = (where as Record<string, unknown>)[PARTITION.field];
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

type HookOptions = { transaction?: Transaction; where?: unknown; individualHooks?: boolean };

/** Hooks on one model the rules watch: every create, update, upsert and delete reports to `CacheRules`. */
export function installCacheRuleHooks(model: ModelCtor<Model>): void {
  const report = (rows: readonly Model[], options: HookOptions, op: RowWrite['op']) => {
    const rules = CacheRules.instance;
    if (rules?.watches(model.name)) rules.written(model.name, rows, options?.transaction, options?.where, op);
  };
  // Rows of models a details rule watches keep their values as read, for the changed paths of their update.
  model.addHook('afterFind', 'framework:cache-rules-as-read', ((found: Model | Model[] | null) => {
    if (!found || !CacheRules.instance?.wantsDetails(model.name)) return;
    for (const row of Array.isArray(found) ? found : [found]) if (row && typeof row === 'object' && 'dataValues' in row) keepAsRead(row as Tracked);
  }) as never);
  model.addHook('afterCreate', 'framework:cache-rules-create', ((row: Model, options: HookOptions) => report([row], options, 'create')) as never);
  model.addHook('afterUpdate', 'framework:cache-rules-update', ((row: Model, options: HookOptions) => report([row], options, 'update')) as never);
  model.addHook('afterDestroy', 'framework:cache-rules-destroy', ((row: Model, options: HookOptions) => report([row], options, 'delete')) as never);
  model.addHook('afterUpsert', 'framework:cache-rules-upsert', (([row]: [Model], options: HookOptions) => report(row ? [row] : [], options, 'update')) as never);
  model.addHook('afterBulkCreate', 'framework:cache-rules-bulk-create', ((rows: Model[], options: HookOptions) => report(rows, options, 'create')) as never);
  // A bulk update or delete without per-row hooks names its rows only by its condition.
  const bulk = (op: RowWrite['op']) => (options: HookOptions) => {
    if (!options?.individualHooks) report([], options, op);
  };
  model.addHook('afterBulkUpdate', 'framework:cache-rules-bulk-update', bulk('update') as never);
  model.addHook('afterBulkDestroy', 'framework:cache-rules-bulk-destroy', bulk('delete') as never);
}
