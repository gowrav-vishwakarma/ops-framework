import { col, DataTypes, literal, Model, Op, Sequelize, where, type IncludeOptions } from 'sequelize';
import { describe, expect, it, vi } from 'vitest';
import { countIncludes, findPage, pageCount, referencedPaths } from './page-count.js';

/** A sales invoice list's shape: belongs-to party / user / branch, a has-one e-invoice, has-many lines and e-way bills. */
const sequelize = new Sequelize('postgres://x@localhost/x', { logging: false });
class Invoice extends Model {}
class Account extends Model {}
class City extends Model {}
class User extends Model {}
class EInvoice extends Model {}
class Line extends Model {}
class EwayBill extends Model {}
for (const [m, name] of [[Invoice, 'Invoice'], [Account, 'Account'], [City, 'City'], [User, 'User'], [EInvoice, 'EInvoice'], [Line, 'Line'], [EwayBill, 'EwayBill']] as const) {
  m.init({ name: DataTypes.STRING, companyId: DataTypes.INTEGER }, { sequelize, modelName: name });
}
Invoice.belongsTo(Account, { as: 'billToParty', foreignKey: 'billToPartyId' });
Account.belongsTo(City, { as: 'city', foreignKey: 'cityId' });
Invoice.belongsTo(User, { as: 'createdBy', foreignKey: 'createdById' });
Invoice.hasOne(EInvoice, { as: 'einvoice', foreignKey: 'invoiceId' });
Invoice.hasMany(Line, { as: 'lines', foreignKey: 'invoiceId' });
Invoice.hasMany(EwayBill, { as: 'ewaybills', foreignKey: 'invoiceId' });

const pin = { companyId: 7 };
const columns: IncludeOptions[] = [
  { association: 'billToParty', required: false, where: pin, attributes: ['id', 'name'], include: [{ association: 'city', required: false, where: pin }] },
  { association: 'createdBy', required: false, where: pin, attributes: ['name'] },
  { association: 'einvoice', required: false, where: pin },
  { association: 'ewaybills', separate: true, where: pin },
];
const aliases = (kept: IncludeOptions[]): unknown[] => kept.map((i) => [i.association, ...(i.include ? [aliases(i.include as IncludeOptions[])] : [])]);

describe('page count: only the joins that can change which records match', () => {
  it('reads the include paths a where refers to: $a.b$ keys, col(), where(), at any depth and under Op.and / Op.or', () => {
    const found = referencedPaths({ [Op.and]: [{ companyId: 7 }, { [Op.or]: [{ '$billToParty.city.name$': 'Surat' }, where(col('createdBy.name'), Op.iLike, '%a%')] }] });
    expect(found !== 'unknown' && [...found].sort()).toEqual(['billToParty', 'billToParty.city', 'createdBy']);
    expect(referencedPaths({ status: 'open' })).toEqual(new Set());
    expect(referencedPaths({ [Op.and]: [literal('EXISTS (SELECT 1)')] })).toBe('unknown');
  });

  it('a list that only shows related columns counts the table alone: every left join (company pin and all) and separate include left out', () => {
    expect(countIncludes(Invoice, columns, new Set())).toEqual({ kept: [], multi: false });
  });

  it('a filter on a related column keeps that join and its parents, no columns; a belongs-to chain needs no distinct', () => {
    const { kept, multi } = countIncludes(Invoice, columns, new Set(['billToParty', 'billToParty.city']));
    expect(aliases(kept)).toEqual([['billToParty', [['city']]]]);
    expect(kept[0]!.attributes).toEqual([]);
    expect(kept[0]!.where).toEqual(pin);
    expect(multi).toBe(false);
  });

  it('an inner join filters (required, or a where without required as Sequelize reads it) and stays; a has-many one counts distinct', () => {
    const inner = countIncludes(Invoice, [...columns, { association: 'lines', required: true, where: { name: 'Soap' } }], new Set());
    expect(aliases(inner.kept)).toEqual([['lines']]);
    expect(inner.multi).toBe(true);
    const implied = countIncludes(Invoice, [{ association: 'billToParty', where: { name: 'A' } }], new Set());
    expect(aliases(implied.kept)).toEqual([['billToParty']]);
    expect(implied.multi).toBe(false);
    // A required child keeps its optional parent (the parent's join carries it).
    const nested = countIncludes(Invoice, [{ association: 'billToParty', required: false, include: [{ association: 'city', required: true }] }], new Set());
    expect(aliases(nested.kept)).toEqual([['billToParty', [['city']]]]);
  });

  it('an include it cannot read (a model class, include all) is kept as given and counted distinct', () => {
    expect(countIncludes(Invoice, [Account], new Set())).toEqual({ kept: [Account], multi: true });
    expect(countIncludes(Invoice, [{ all: true }], new Set()).multi).toBe(true);
  });

  it('pageCount asks Sequelize for the lean count; raw SQL in the where keeps every join (distinct), as before', async () => {
    const count = vi.spyOn(Invoice, 'count').mockResolvedValue(3 as never);
    await pageCount(Invoice, { where: { companyId: 7 }, include: columns });
    expect(count.mock.calls[0]![0]).toEqual({ where: { companyId: 7 } });
    await pageCount(Invoice, { where: { '$billToParty.name$': 'A' }, include: columns });
    expect(count.mock.calls[1]![0]).toMatchObject({ distinct: false });
    expect(aliases(count.mock.calls[1]![0]!.include as IncludeOptions[])).toEqual([['billToParty']]);
    await pageCount(Invoice, { where: literal('1 = 1'), include: columns });
    expect(count.mock.calls[2]![0]).toMatchObject({ distinct: true });
    expect(aliases(count.mock.calls[2]![0]!.include as IncludeOptions[])).toEqual([['billToParty', [['city']]], ['createdBy'], ['einvoice']]);
    count.mockRestore();
  });

  it('findPage reads the page with every include and counts it leanly; without a count it reads the page only', async () => {
    const count = vi.spyOn(Invoice, 'count').mockResolvedValue(12 as never);
    const findAll = vi.spyOn(Invoice, 'findAll').mockResolvedValue([] as never);
    expect(await findPage(Invoice, { where: { companyId: 7 }, include: columns, limit: 50 })).toEqual({ rows: [], count: 12 });
    expect(findAll.mock.calls[0]![0]).toMatchObject({ include: columns, limit: 50 });
    expect(await findPage(Invoice, { where: { companyId: 7 }, include: columns }, false)).toEqual({ rows: [] });
    expect(count).toHaveBeenCalledTimes(1);
    count.mockRestore();
    findAll.mockRestore();
  });
});
