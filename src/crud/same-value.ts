/**
 * Whether a stored value and a new one are the same for `changed`: as text for plain values (a number and its text are
 * the same), as JSON for objects and lists (as text every object would read `[object Object]`).
 */
export function sameValue(a: unknown, b: unknown): boolean {
  const json = (v: unknown) => v !== null && typeof v === 'object' && !(v instanceof Date);
  if (json(a) || json(b)) return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return String(a ?? '') === String(b ?? '');
}
