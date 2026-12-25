import { describe, expect, it } from 'vitest';
import { buildColumnFilterClause, buildColumnFilterClauseBind, rowMatchesColumnWhere, splitColumnWhere } from './column-filter.js';

const column = (field: string) => ({ name: 'acc.name', amount: 'atr.amount', day: 'at.day' })[field] ?? null;
const sql = (where: unknown) => {
  const values: Record<string, unknown> = {};
  return { sql: buildColumnFilterClause(where, column, values), values };
};

describe('column filters of a report', () => {
  it('each operator as SQL; a column the report has not is left out', () => {
    expect(sql({ $and: [{ name: { $iLike: '%cash%' } }, { amount: { $gt: 5 } }, { other: { $eq: 1 } }] })).toEqual({
      sql: 'acc.name::text ILIKE :colFilter0 AND atr.amount > :colFilter1',
      values: { colFilter0: '%cash%', colFilter1: 5 },
    });
    expect(sql({ amount: { $between: [1, 9] } })).toEqual({ sql: 'atr.amount BETWEEN :colFilter0 AND :colFilter0_1', values: { colFilter0: 1, colFilter0_1: 9 } });
    expect(sql({ name: { $in: ['A', 'B'] } }).sql).toBe('acc.name IN (:colFilter0)');
    expect(sql({ name: { $notIn: ['A', 'B'] } }).sql).toBe('(acc.name IN (:colFilter0)) IS NOT TRUE');
    expect(sql({ name: { $in: [] } }).sql).toBe('FALSE');
    expect(sql({ name: { $notIn: [] } }).sql).toBe('(FALSE) IS NOT TRUE');
    expect(sql({ name: { $iLike: '' } }).sql).toBe('');
  });

  it('a denial keeps the rows with no value', () => {
    expect(sql({ name: { $notILike: 'cash' } }).sql).toBe('(acc.name::text ILIKE :colFilter0) IS NOT TRUE');
    expect(sql({ amount: { $ne: 500 } })).toEqual({ sql: '(atr.amount = :colFilter0) IS NOT TRUE', values: { colFilter0: 500 } });
    expect(sql({ day: { $notBetween: ['a', 'b'] } }).sql).toBe('(at.day BETWEEN :colFilter0 AND :colFilter0_1) IS NOT TRUE');
  });

  it('several operators on one column all apply; lists of them join as asked, each value bound once', () => {
    expect(sql({ day: { $gte: 'a', $lte: 'b' } })).toEqual({ sql: '(at.day >= :colFilter0 AND at.day <= :colFilter0_1)', values: { colFilter0: 'a', colFilter0_1: 'b' } });
    expect(sql({ name: { $or: [{ $iLike: 'a' }, { $iLike: 'b' }] } })).toEqual({
      sql: '(acc.name::text ILIKE :colFilter0 OR acc.name::text ILIKE :colFilter0_1)',
      values: { colFilter0: 'a', colFilter0_1: 'b' },
    });
    const bound: unknown[] = ['first'];
    expect(buildColumnFilterClauseBind({ name: { $notILike: 'x' }, amount: { $gte: 1, $lt: 3 } }, column, bound)).toBe('(acc.name::text ILIKE $2) IS NOT TRUE AND (atr.amount >= $3 AND atr.amount < $4)');
    expect(bound).toEqual(['first', 'x', 1, 3]);
  });

  it('two clauses of one query keep their own values', () => {
    const values: Record<string, unknown> = {};
    buildColumnFilterClause({ name: { $eq: 'A' } }, column, values);
    expect(buildColumnFilterClause({ name: { $eq: 'B' } }, column, values, 'not0_')).toBe('acc.name = :not0_0');
    expect(values).toEqual({ colFilter0: 'A', not0_0: 'B' });
  });

  it('splits what a line must be from what no line may be', () => {
    expect(splitColumnWhere({ $and: [{ name: { $iLike: '%a%' } }, { name: { $and: [{ $notILike: 'b' }, { $notILike: 'c' }] } }, { amount: { $gt: 1, $ne: 5 } }, { day: { $notIn: ['d'] } }] })).toEqual({
      matching: { $and: [{ name: { $iLike: '%a%' } }, { amount: { $gt: 1 } }] },
      excluded: [{ name: { $iLike: 'b' } }, { name: { $iLike: 'c' } }, { amount: { $eq: 5 } }, { day: { $in: ['d'] } }],
    });
    expect(splitColumnWhere(undefined)).toEqual({ matching: { $and: [] }, excluded: [] });
  });

  it('rows built in code are filtered the same way', () => {
    const rows = [{ name: 'Cash', amount: 5 }, { name: 'Bank', amount: 7 }, { name: null, amount: 9 }];
    const kept = (where: unknown) => rows.filter((row) => rowMatchesColumnWhere(row, where)).map((row) => row.amount);
    expect(kept({ name: { $notILike: 'cash' } })).toEqual([7, 9]);
    expect(kept({ amount: { $gte: 6, $lte: 8 } })).toEqual([7]);
    expect(kept({ name: { $or: [{ $iLike: 'cash' }, { $iLike: 'bank' }] } })).toEqual([5, 7]);
    expect(kept({ amount: { $ne: 7 } })).toEqual([5, 9]);
  });
});
