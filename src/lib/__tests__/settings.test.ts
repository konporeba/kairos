import { settingEntity, settingsOf, timeZoneOf } from '@/lib/settings';

describe('time zone setting (S-10)', () => {
  it('keeps a zone this device knows, else Europe/Warsaw', () => {
    expect(timeZoneOf('Europe/London')).toBe('Europe/London');
    expect(timeZoneOf('Mars/Base')).toBe('Europe/Warsaw');
    expect(timeZoneOf(null)).toBe('Europe/Warsaw');
  });

  it('reads it from the row; defaults before any settings or on older device rows', () => {
    expect(settingEntity.fromRow({ id: 'o', time_zone: 'Europe/London' }).timeZone).toBe('Europe/London');
    expect(settingsOf([], 'o').timeZone).toBe('Europe/Warsaw');
    const old = { ...settingsOf([], 'o'), timeZone: undefined } as unknown as ReturnType<typeof settingsOf>;
    expect(settingEntity.normalise!(old).timeZone).toBe('Europe/Warsaw');
  });
});
