import { describe, expect, it } from 'vitest';
import { MemoryRealtimeStore } from './realtime-store.js';
import { RateLimit } from './rate-limit.js';

const session = { companyId: 1, userId: 2, platformUserId: 3, branchIds: [], sessionKey: 'k' };
const change = { rule: 'settings', level: 'inform', paths: ['CompanySettings.x'], at: '2026-12-05T00:00:00Z' };

describe('memory realtime store', () => {
  it('a ticket opens once and not after its life', async () => {
    const store = new MemoryRealtimeStore();
    await store.putTicket('a', session, 1000);
    expect(await store.takeTicket('a')).toEqual(session);
    expect(await store.takeTicket('a')).toBeNull();
    await store.putTicket('b', session, -1);
    expect(await store.takeTicket('b')).toBeNull();
  });

  it('versions per company; changes since a version, incomplete once the log no longer reaches back', async () => {
    const store = new MemoryRealtimeStore(2);
    for (let i = 0; i < 3; i++) await store.record(1, change);
    expect(await store.version(1)).toBe(3);
    expect(await store.version(2)).toBe(0);
    expect(await store.changesSince(1, 1)).toMatchObject({ version: 3, complete: true, changes: [{ version: 2 }, { version: 3 }] });
    expect(await store.changesSince(1, 0)).toMatchObject({ complete: false });
    expect(await store.changesSince(1, 3)).toEqual({ version: 3, changes: [], complete: true });
  });
});

describe('rate limit', () => {
  it('allows its rate, refuses a burst over it, refills with time', () => {
    const limit = new RateLimit();
    expect([1, 2, 3].map(() => limit.take('x', 2, 1000))).toEqual([true, true, false]);
    expect(limit.take('x', 2, 1500)).toBe(true);
    expect(limit.take('y', 2, 1500)).toBe(true);
  });
});
