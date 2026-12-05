import { describe, expect, it } from 'vitest';
import { changedPaths, pathMatches } from './json-paths.js';

describe('changedPaths', () => {
  it('names each changed plain value by its dotted path, into nested objects; lists are one value', () => {
    const before = { allowBranchWiseAccount: false, decimals: { qty: 2, rate: 2 }, tags: ['a', 'b'], same: 'x' };
    const after = { allowBranchWiseAccount: true, decimals: { qty: 3, rate: 2 }, tags: ['b', 'a'], same: 'x', added: 1 };
    expect(changedPaths(before, after, 'accountSettings').sort()).toEqual(
      ['accountSettings.added', 'accountSettings.allowBranchWiseAccount', 'accountSettings.decimals.qty', 'accountSettings.tags'].sort(),
    );
  });

  it('nothing for equal values (a number and its text are the same); a plain value that became an object is one change', () => {
    expect(changedPaths({ a: { b: 1 } }, { a: { b: '1' } })).toEqual([]);
    expect(changedPaths('2', 2, 'x')).toEqual([]);
    expect(changedPaths(null, { b: 1 }, 'a')).toEqual(['a.b']);
    expect(changedPaths({}, 'text', 'a')).toEqual(['a']);
  });
});

describe('pathMatches', () => {
  it('a pattern names its path and everything under it; * is one segment, a trailing ** any rest', () => {
    expect(pathMatches(['CompanySettings.accountSettings'], 'CompanySettings.accountSettings.allowBranchWiseAccount')).toBe(true);
    expect(pathMatches(['CompanySettings.*.allowBranchWiseAccount'], 'CompanySettings.accountSettings.allowBranchWiseAccount')).toBe(true);
    expect(pathMatches(['CompanySettings.**'], 'CompanySettings.itemSettings.x.y')).toBe(true);
    expect(pathMatches(['CompanySettings.itemSettings'], 'CompanySettings.accountSettings.x')).toBe(false);
    expect(pathMatches(['CompanySettings.accountSettings.x'], 'CompanySettings.accountSettings')).toBe(false);
    expect(pathMatches([], 'Series')).toBe(false);
  });
});
