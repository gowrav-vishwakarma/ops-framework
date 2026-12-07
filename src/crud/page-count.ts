import type { FindOptions, IncludeOptions, Model, ModelStatic, WhereOptions } from 'sequelize';

type AnyModel = ModelStatic<Model>;
type Association = { target: AnyModel; isMultiAssociation?: boolean };

/** The include paths a where refers to (`$billToParty.name$` → `billToParty`), or `unknown` when it holds SQL it cannot read. */
export function referencedPaths(where: unknown): Set<string> | 'unknown' {
  const paths = new Set<string>();
  const add = (dotted: string) => {
    const parts = dotted.split('.');
    for (let i = 1; i < parts.length; i++) paths.add(parts.slice(0, i).join('.'));
  };
  let unknown = false;
  const walk = (value: unknown): void => {
    if (unknown || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(walk);
    const kind = (value as object).constructor?.name;
    // Raw SQL can join anything: the count keeps every join then.
    if (kind === 'Literal') {
      unknown = true;
      return;
    }
    if (kind === 'Col') return add(String((value as { col: unknown }).col));
    if (kind === 'Where') {
      walk((value as { attribute?: unknown }).attribute);
      return walk((value as { logic?: unknown }).logic);
    }
    if (kind === 'Fn') return walk((value as { args?: unknown }).args);
    if (kind === 'Cast') return walk((value as { val?: unknown }).val);
    for (const key of Object.keys(value)) {
      const nested = /^\$(.+)\$$/.exec(key);
      if (nested) add(nested[1]!);
      walk((value as Record<string, unknown>)[key]);
    }
    for (const key of Object.getOwnPropertySymbols(value)) walk((value as Record<symbol, unknown>)[key]);
  };
  walk(where);
  return unknown ? 'unknown' : paths;
}

/** The association an include names: `association` (alias or object), `as`, or the one association to its `model`. */
function associationOf(parent: AnyModel, include: IncludeOptions): Association | undefined {
  const all = parent.associations as Record<string, Association>;
  const given = include.association as unknown;
  if (given && typeof given === 'object') return given as Association;
  const alias = typeof given === 'string' ? given : include.as;
  if (alias) return all[alias];
  const matching = Object.values(all).filter((assoc) => assoc.target === include.model);
  return matching.length === 1 ? matching[0] : undefined;
}

const aliasOf = (include: IncludeOptions, assoc: Association | undefined): string =>
  typeof include.association === 'string' ? include.association : (include.as ?? (assoc as { as?: string } | undefined)?.as ?? '');

/**
 * The includes a count needs: only those that can drop a record, i.e. inner joins (`required`, or a `where` without
 * `required`, as Sequelize reads it) and those the where refers to, with their parents. A left join that nothing refers
 * to never changes which records match (it only repeats them), so it is left out; `separate` ones never join.
 * `multi`: a kept join can repeat a record (has-many, many-to-many, or an association it cannot tell), so count distinct.
 */
export function countIncludes(parent: AnyModel, includes: readonly unknown[], referenced: Set<string>, prefix = ''): { kept: IncludeOptions[]; multi: boolean } {
  const kept: IncludeOptions[] = [];
  let multi = false;
  for (const raw of includes) {
    // A model class, `{ all: true }` or anything else it cannot read: kept as given, counted distinct.
    if (!raw || typeof raw !== 'object' || (raw as { all?: unknown }).all !== undefined) {
      kept.push(raw as IncludeOptions);
      multi = true;
      continue;
    }
    const include = raw as IncludeOptions;
    if (include.separate) continue;
    const assoc = associationOf(parent, include);
    const path = prefix ? `${prefix}.${aliasOf(include, assoc)}` : aliasOf(include, assoc);
    const children = assoc ? countIncludes(assoc.target, include.include ?? [], referenced, path) : { kept: [...(include.include ?? [])] as IncludeOptions[], multi: true };
    const inner = include.required === true || (include.required === undefined && include.where !== undefined);
    if (!assoc || inner || include.right === true || referenced.has(path) || children.kept.length) {
      const { include: _children, attributes: _attributes, order: _order, limit: _limit, ...rest } = include;
      kept.push({ ...rest, attributes: [], ...(children.kept.length ? { include: children.kept } : {}) });
      multi ||= !assoc || assoc.isMultiAssociation === true || children.multi;
    }
  }
  return { kept, multi };
}

/** What the count of a page reads: its filters and the joins that can change them. */
export type CountOptions = Pick<FindOptions, 'where' | 'include' | 'transaction' | 'paranoid' | 'logging'>;

/**
 * The number of records a page's options match, without its page joins: the table alone (`count(*)`) unless a
 * filter needs a join (`countIncludes`), and `count(DISTINCT id)` only when a kept join can repeat a record.
 * Sequelize's `findAndCountAll` keeps every include in the count: a list showing the party, the user and the branch
 * counted 116k invoices through all those joins (0.8–2.9 s on QA) where the table alone takes 40 ms.
 */
export async function pageCount(model: AnyModel, options: CountOptions): Promise<number> {
  const includes = options.include === undefined ? [] : Array.isArray(options.include) ? options.include : [options.include];
  const referenced = referencedPaths(options.where);
  const { kept, multi } =
    referenced === 'unknown'
      ? { kept: (includes as IncludeOptions[]).filter((include) => !(include as IncludeOptions | undefined)?.separate), multi: true }
      : countIncludes(model, includes, referenced);
  return model.count({
    ...(options.where !== undefined ? { where: options.where as WhereOptions } : {}),
    ...(kept.length ? { include: kept, distinct: multi } : {}),
    ...(options.transaction ? { transaction: options.transaction } : {}),
    ...(options.paranoid !== undefined ? { paranoid: options.paranoid } : {}),
    ...(options.logging !== undefined ? { logging: options.logging } : {}),
  });
}

/**
 * A page and its count side by side (what `findAndCountAll` answers), the count by `pageCount`; `count: false` reads
 * the page only (the caller holds the total: the next page of the same filter).
 */
export async function findPage<M extends Model>(model: ModelStatic<M>, options: FindOptions, count = true): Promise<{ rows: M[]; count?: number }> {
  const [total, rows] = await Promise.all([count ? pageCount(model as unknown as AnyModel, options) : Promise.resolve(undefined), model.findAll(options)]);
  return total === undefined ? { rows } : { rows, count: total };
}
