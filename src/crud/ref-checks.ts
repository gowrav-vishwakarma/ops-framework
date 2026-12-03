import { literal, Op, QueryTypes, Utils, type Model, type ModelStatic, type WhereOptions } from 'sequelize';
import { currentTenant } from '../tenancy/context.js';
import { sequelizeOf } from '../tenancy/guards.js';
import { PARTITION } from '../tenancy/partition.js';
import type { Attrs, OpContext } from './op-context.js';

interface BelongsTo {
  associationType: string;
  foreignKey: string;
  targetKey?: string;
  as: string;
  target: ModelStatic<Model>;
}

const partitioned = (model: ModelStatic<Model>) => PARTITION.field in model.getAttributes() && !PARTITION.exempt.includes(model.name);

/**
 * A write's references stay inside its company: every foreign key the create sets, or the update
 * changes, that points at a company's table must name a row of the record's own company. The
 * database's foreign key only says the row exists (in a shared schema, maybe another company's).
 * One statement for all of them; a miss is a field error on the key. Empty keys (null, 0, '') and
 * shared tables (partition `exempt`) are left to the database.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function checkRefs(c: OpContext<any, Attrs, any, any>): Promise<void> {
  await checkRefsMany([c]);
}

interface Probe {
  field: string;
  label: string;
  target: ModelStatic<Model>;
  key: string;
  value: unknown;
  company: unknown;
}

/** The references a row's write sets (create) or changes (update) to a company's table. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function probesOf(c: OpContext<any, Attrs, any, any>): Probe[] {
  const row = c.row as Model;
  const model = row.constructor as ModelStatic<Model>;
  const company = (row.get(PARTITION.field) as number | undefined) ?? currentTenant()?.ref.companyId;
  if (!company) return [];
  const probes: Probe[] = [];
  for (const assoc of Object.values(model.associations ?? {}) as unknown as BelongsTo[]) {
    if (assoc.associationType !== 'BelongsTo' || !partitioned(assoc.target)) continue;
    const field = assoc.foreignKey;
    const value = row.get(field);
    if (value === null || value === undefined || value === '' || value === 0 || value === '0') continue;
    if (c.op !== 'create' && !row.changed(field as never)) continue;
    if (probes.some((p) => p.field === field)) continue;
    probes.push({ field, label: assoc.as.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase(), target: assoc.target, key: assoc.targetKey ?? 'id', value, company });
  }
  return probes;
}

/**
 * The references of many writes (a batch save, or one write): one statement for all of them, each table read once for
 * every value the rows name; a miss is a field error on that row's key.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function checkRefsMany(cs: readonly OpContext<any, Attrs, any, any>[]): Promise<void> {
  const rows = cs.map((c) => ({ c, probes: probesOf(c) })).filter((row) => row.probes.length);
  if (!rows.length) return;
  // One part per table, key and company: every value the rows name.
  const groups = new Map<string, { target: ModelStatic<Model>; key: string; company: unknown; values: Set<unknown> }>();
  const groupOf = (p: Probe) => `${p.target.name}|${p.key}|${String(p.company)}`;
  for (const { probes } of rows) {
    for (const p of probes) {
      const id = groupOf(p);
      if (!groups.has(id)) groups.set(id, { target: p.target, key: p.key, company: p.company, values: new Set() });
      groups.get(id)!.values.add(p.value);
    }
  }
  const sequelize = sequelizeOf(rows[0]!.c.t);
  const generator = (sequelize.getQueryInterface() as unknown as { queryGenerator: { selectQuery(table: unknown, options: object, model: unknown): string } }).queryGenerator;
  const ids = [...groups.keys()];
  const parts = ids.map((id, i) => {
    const g = groups.get(id)!;
    const where = { [Op.and]: [{ [g.key]: { [Op.in]: [...g.values] } }, { [PARTITION.field]: g.company }] };
    const options = Utils.mapOptionFieldNames({ attributes: [[literal(String(i)), 'g'], [literal(`${sequelize.getQueryInterface().quoteIdentifier(g.target.getAttributes()[g.key]?.field ?? g.key)}::text`), 'v']], where } as never, g.target as never);
    return `(${generator.selectQuery(g.target.getTableName(), options, g.target).replace(/;\s*$/, '')})`;
  });
  const found = new Set((await sequelize.query<{ g: number; v: string }>(parts.join(' UNION ALL '), { type: QueryTypes.SELECT, transaction: rows[0]!.c.t })).map((r) => `${ids[Number(r.g)]}#${r.v}`));
  for (const { c, probes } of rows) {
    for (const p of probes) if (!found.has(`${groupOf(p)}#${String(p.value)}`)) c.issues.field(p.field, `The selected ${p.label} was not found.`);
  }
}
