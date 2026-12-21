import { timePicks } from '@/lib/time-picks';

describe('"how long did this take?" picks (S-19)', () => {
  it('none without timer time', () => {
    expect(timePicks({}, jest.fn(), jest.fn())).toEqual([]);
    expect(timePicks({ timerMinutes: 0 }, jest.fn(), jest.fn())).toEqual([]);
  });

  it('the timer total first, then 15m · 30m · 1h · 2h, then Other', () => {
    const log = jest.fn();
    const other = jest.fn();
    const picks = timePicks({ timerMinutes: 25 }, log, other);
    expect(picks.map((p) => p.label)).toEqual(['25m (timer)', '15m', '30m', '1h', '2h', 'Other']);
    picks[0].run();
    picks[3].run();
    picks[5].run();
    expect(log.mock.calls).toEqual([[25], [60]]);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('a run past 4 hours is labelled capped', () => {
    expect(timePicks({ timerMinutes: 240, timerCapped: true }, jest.fn(), jest.fn())[0].label).toBe('4h (capped)');
  });
});
