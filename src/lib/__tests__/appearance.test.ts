import {
  DEFAULT_APPEARANCE,
  nextSwitchAt,
  parseAppearance,
  scheduleLabel,
  scheduledScheme,
  schemeAt,
  toggled,
  type AppearancePrefs,
} from '@/lib/appearance';

const at = (hhmm: string, day = 24) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2026, 11, day, h, m, 0, 0);
};

describe('parseAppearance', () => {
  it('defaults to auto, light from 07:00 and dark from 19:00', () => {
    expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(DEFAULT_APPEARANCE).toMatchObject({ mode: 'auto', dayStart: '07:00', nightStart: '19:00' });
  });

  it('replaces malformed values with the defaults', () => {
    expect(parseAppearance('not json')).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance(JSON.stringify({ mode: 'neon', dayStart: '7am', nightStart: '25:00' }))).toEqual(DEFAULT_APPEARANCE);
    expect(parseAppearance(JSON.stringify({ override: { scheme: 'blue', until: 'x' } })).override).toBeNull();
  });

  it('keeps valid values', () => {
    const prefs = { mode: 'dark', dayStart: '06:30', nightStart: '20:15', override: null };
    expect(parseAppearance(JSON.stringify(prefs))).toEqual(prefs);
  });
});

describe('scheduledScheme', () => {
  const auto = DEFAULT_APPEARANCE;

  it('is light from day start up to night start, dark otherwise', () => {
    expect(scheduledScheme(auto, at('06:59'), null)).toBe('dark');
    expect(scheduledScheme(auto, at('07:00'), null)).toBe('light');
    expect(scheduledScheme(auto, at('12:00'), null)).toBe('light');
    expect(scheduledScheme(auto, at('18:59'), null)).toBe('light');
    expect(scheduledScheme(auto, at('19:00'), null)).toBe('dark');
    expect(scheduledScheme(auto, at('23:30'), null)).toBe('dark');
  });

  it('wraps past midnight when night starts before day', () => {
    const late: AppearancePrefs = { ...auto, dayStart: '20:00', nightStart: '04:00' };
    expect(scheduledScheme(late, at('22:00'), null)).toBe('light');
    expect(scheduledScheme(late, at('02:00'), null)).toBe('light');
    expect(scheduledScheme(late, at('10:00'), null)).toBe('dark');
  });

  it('stays light when both times are the same', () => {
    expect(scheduledScheme({ ...auto, dayStart: '08:00', nightStart: '08:00' }, at('23:00'), null)).toBe('light');
  });

  it('honours fixed modes and the device setting', () => {
    expect(scheduledScheme({ ...auto, mode: 'dark' }, at('12:00'), null)).toBe('dark');
    expect(scheduledScheme({ ...auto, mode: 'light' }, at('23:00'), null)).toBe('light');
    expect(scheduledScheme({ ...auto, mode: 'system' }, at('12:00'), 'dark')).toBe('dark');
    expect(scheduledScheme({ ...auto, mode: 'system' }, at('23:00'), null)).toBe('light');
  });
});

describe('nextSwitchAt', () => {
  it('finds the next day or night start', () => {
    expect(nextSwitchAt(DEFAULT_APPEARANCE, at('10:00'))).toEqual(at('19:00'));
    expect(nextSwitchAt(DEFAULT_APPEARANCE, at('19:00'))).toEqual(at('07:00', 25));
    expect(nextSwitchAt(DEFAULT_APPEARANCE, at('03:00'))).toEqual(at('07:00'));
  });

  it('is null outside auto mode or when the schedule never switches', () => {
    expect(nextSwitchAt({ ...DEFAULT_APPEARANCE, mode: 'light' }, at('10:00'))).toBeNull();
    expect(nextSwitchAt({ ...DEFAULT_APPEARANCE, dayStart: '09:00', nightStart: '09:00' }, at('10:00'))).toBeNull();
  });
});

describe('toggled', () => {
  it('flips auto mode until the next scheduled switch, then the schedule resumes', () => {
    const flipped = toggled(DEFAULT_APPEARANCE, at('10:00'), null);
    expect(flipped.mode).toBe('auto');
    expect(flipped.override).toEqual({ scheme: 'dark', until: at('19:00').toISOString() });
    expect(schemeAt(flipped, at('18:00'), null)).toBe('dark');
    expect(schemeAt(flipped, at('19:30'), null)).toBe('dark');
    expect(schemeAt(flipped, at('08:00', 25), null)).toBe('light');
  });

  it('removes a live flip on the second tap', () => {
    const once = toggled(DEFAULT_APPEARANCE, at('10:00'), null);
    expect(toggled(once, at('10:05'), null).override).toBeNull();
  });

  it('swaps a fixed mode', () => {
    expect(toggled({ ...DEFAULT_APPEARANCE, mode: 'light' }, at('10:00'), null).mode).toBe('dark');
    expect(toggled({ ...DEFAULT_APPEARANCE, mode: 'dark' }, at('10:00'), null).mode).toBe('light');
  });

  it('flips the device setting for 12 hours', () => {
    const flipped = toggled({ ...DEFAULT_APPEARANCE, mode: 'system' }, at('10:00'), 'light');
    expect(flipped.override).toEqual({ scheme: 'dark', until: at('22:00').toISOString() });
  });
});

describe('scheduleLabel', () => {
  it('describes each mode', () => {
    expect(scheduleLabel(DEFAULT_APPEARANCE)).toBe('Light from 07:00 · dark from 19:00');
    expect(scheduleLabel({ ...DEFAULT_APPEARANCE, mode: 'dark' })).toBe('Always dark');
  });
});
