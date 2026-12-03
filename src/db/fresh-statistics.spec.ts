import { describe, expect, it } from 'vitest';
import { memoryThrottle, needsAnalyze, redisThrottle } from './fresh-statistics.js';

describe('fresh statistics after a big bulk insert', () => {
  const options = { minRows: 500, share: 0.2 };

  it('a table is analyzed only after a big insert that is a large part of it: never one counted, a young one, not a big one barely changed', () => {
    expect(needsAnalyze(1000, -1, options)).toBe(true);
    expect(needsAnalyze(1000, 0, options)).toBe(true);
    expect(needsAnalyze(1000, 4000, options)).toBe(true);
    expect(needsAnalyze(1000, 5_000_000, options)).toBe(false);
    expect(needsAnalyze(499, -1, options)).toBe(false);
  });

  it('a table is claimed once per throttle window, per pod; across pods the first Redis SET NX wins, a Redis error falls back to the pod', async () => {
    let now = 0;
    const pod = memoryThrottle(() => now);
    expect([await pod.claim('a:s.t', 1000), await pod.claim('a:s.t', 1000), await pod.claim('b:s.t', 1000)]).toEqual([true, false, true]);
    now = 1001;
    expect(await pod.claim('a:s.t', 1000)).toBe(true);
    const keys = new Set<string>();
    const redis = { set: async (key: string) => (keys.has(key) ? null : (keys.add(key), 'OK' as const)) };
    const shared = redisThrottle(redis, memoryThrottle(), 'qa:');
    expect([await shared.claim('a:s.t', 1000), await shared.claim('a:s.t', 1000)]).toEqual([true, false]);
    // Another environment on the same Redis (its own prefix) claims its own.
    expect(await redisThrottle(redis, memoryThrottle(), 'e2e:').claim('a:s.t', 1000)).toBe(true);
    expect([...keys]).toEqual(['qa:ops:analyze:a:s.t', 'e2e:ops:analyze:a:s.t']);
    const broken = redisThrottle({ set: async () => Promise.reject(new Error('down')) }, memoryThrottle(() => 0));
    expect([await broken.claim('x', 1000), await broken.claim('x', 1000)]).toEqual([true, false]);
  });
});
