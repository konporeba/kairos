import { isDayFilter, onDays } from '@/lib/views';

const t = (startDate: string | null, dueDate: string | null) => ({ startDate, dueDate });
const TODAY = '2026-12-25';

describe('matrix day filter', () => {
  it('keeps everything for all days and only undated tasks for no date', () => {
    expect(onDays(t(null, null), 'all', TODAY)).toBe(true);
    expect(onDays(t(null, '2026-12-01'), 'all', TODAY)).toBe(true);
    expect(onDays(t(null, null), 'none', TODAY)).toBe(true);
    expect(onDays(t(null, '2026-12-25'), 'none', TODAY)).toBe(false);
  });

  it('shows overdue tasks under today and the next 7 days, but not under tomorrow', () => {
    const overdue = t(null, '2026-12-20');
    expect(onDays(overdue, 'today', TODAY)).toBe(true);
    expect(onDays(overdue, 'week', TODAY)).toBe(true);
    expect(onDays(overdue, 'tomorrow', TODAY)).toBe(false);
    expect(onDays(t(null, '2026-12-31'), 'week', TODAY)).toBe(true);
    expect(onDays(t(null, '2027-01-01'), 'week', TODAY)).toBe(false);
    expect(onDays(t(null, '2026-12-26'), 'today', TODAY)).toBe(false);
  });

  it('counts a task over several days on each of its days', () => {
    const span = t('2026-12-24', '2026-12-28');
    expect(onDays(span, 'today', TODAY)).toBe(true);
    expect(onDays(span, 'tomorrow', TODAY)).toBe(true);
    expect(onDays(span, '2026-12-28', TODAY)).toBe(true);
    expect(onDays(span, '2026-12-29', TODAY)).toBe(false);
    expect(onDays(t('2026-12-30', null), '2026-12-30', TODAY)).toBe(true);
  });

  it('reads known keys and calendar days only', () => {
    expect(isDayFilter('week')).toBe(true);
    expect(isDayFilter('2026-12-30')).toBe(true);
    expect(isDayFilter('soon')).toBe(false);
    expect(isDayFilter(undefined)).toBe(false);
  });
});
