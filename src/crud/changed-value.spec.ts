import { describe, expect, it } from 'vitest';
import { sameValue } from './crud.service.js';

describe("a step's changed(field)", () => {
  it('compares plain values as text and JSON columns as JSON (an edited object is a change)', () => {
    expect(sameValue(5, '5')).toBe(true);
    expect(sameValue(null, '')).toBe(true);
    expect(sameValue('a', 'b')).toBe(false);
    expect(sameValue({ Leads: { view: true } }, { Leads: { view: false } })).toBe(false);
    expect(sameValue({ a: 1 }, { a: 1 })).toBe(true);
    expect(sameValue([1, 2], [2, 3])).toBe(false);
    expect(sameValue(null, {})).toBe(false);
  });
});
