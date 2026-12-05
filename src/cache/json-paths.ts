import { sameValue } from '../crud/same-value.js';

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

/**
 * The dotted paths that differ between two values, down to plain values: `{ a: { b: 1, c: 2 } }` against
 * `{ a: { b: 1, c: 3 } }` is `['a.c']`. A list is one value (`a.items`), so a reordered list is one change.
 * `prefix` starts every path (a JSON column's name).
 */
export function changedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (isObject(before) || isObject(after)) {
    const a = isObject(before) ? before : {};
    const b = isObject(after) ? after : {};
    const out: string[] = [];
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) out.push(...changedPaths(a[key], b[key], prefix ? `${prefix}.${key}` : key));
    // An object that became a plain value (or the other way round) changed as a whole.
    if (out.length === 0 && isObject(before) !== isObject(after) && !sameValue(before, after)) out.push(prefix);
    return out;
  }
  return sameValue(before, after) ? [] : [prefix];
}

/**
 * Whether `path` is named by one of `patterns`: a pattern is a dotted path where `*` is any one segment and a trailing
 * `**` any rest (`accountSettings.**`); a pattern also names every path under it (`accountSettings` names
 * `accountSettings.allowBranchWiseAccount`).
 */
export function pathMatches(patterns: readonly string[], path: string): boolean {
  const parts = path.split('.');
  return patterns.some((pattern) => {
    const want = pattern.split('.');
    for (let i = 0; i < want.length; i++) {
      if (want[i] === '**') return true;
      if (i >= parts.length) return false;
      if (want[i] !== '*' && want[i] !== parts[i]) return false;
    }
    return true;
  });
}
