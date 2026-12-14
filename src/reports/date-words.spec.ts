import { afterEach, describe, expect, it, vi } from 'vitest';
import { dateWord } from './runner.js';

const user = (extra: Record<string, unknown> = {}) => ({ id: 1, companyId: 1, ...extra });

describe('report date words: the user\'s day', () => {
  afterEach(() => vi.useRealTimers());

  it('today, fyToDate and monthStart follow the user\'s own day (00:30 in India is 19:00 UTC the day before)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T19:00:00Z'));
    const india = user({ today: '2026-12-01' });
    expect([dateWord('today', india), dateWord('fyToDate', india), dateWord('monthStart', india)]).toEqual(['2026-12-01', '2026-12-01', '2026-12-01']);
  });

  it('(decoy) a user with no day of its own: the server\'s UTC day, as before', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T19:00:00Z'));
    expect([dateWord('today', user()), dateWord('monthStart', user())]).toEqual(['2026-11-30', '2026-11-01']);
  });

  it('the default year is the one the user\'s day is in: 1 April in India while UTC is still 31 March', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-31T19:00:00Z'));
    expect([dateWord('fyStart', user({ today: '2026-04-01' })), dateWord('fyEnd', user({ today: '2026-04-01' }))]).toEqual(['2026-04-01', '2027-03-31']);
    expect(dateWord('fyStart', user()), 'with no day of its own: the UTC day\'s year').toBe('2025-04-01');
  });

  it('a stated financial year wins over the day; a date that is not a word passes through', () => {
    const u = user({ today: '2026-12-01', fiscalYearStart: '2025-04-01' });
    expect([dateWord('fyStart', u), dateWord('fyEnd', u), dateWord('2026-06-15', u)]).toEqual(['2025-04-01', '2026-03-31', '2026-06-15']);
  });
});
