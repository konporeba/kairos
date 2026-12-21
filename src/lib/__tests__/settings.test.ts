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

describe('weekly review day and time (S-27)', () => {
  it('defaults to Sunday 18:00 before any settings or on older device rows', () => {
    expect(settingsOf([], 'o')).toMatchObject({ reviewDay: 7, reviewTime: '18:00' });
    const old = { ...settingsOf([], 'o'), reviewDay: undefined, reviewTime: undefined } as unknown as ReturnType<typeof settingsOf>;
    expect(settingEntity.normalise!(old)).toMatchObject({ reviewDay: 7, reviewTime: '18:00' });
  });

  it('reads and creates them from server fields; an invalid day is Sunday', () => {
    expect(settingEntity.fromRow({ id: 'o', review_day: 5, review_time: '16:30:00' })).toMatchObject({ reviewDay: 5, reviewTime: '16:30' });
    expect(settingEntity.fromRow({ id: 'o', review_day: 9 }).reviewDay).toBe(7);
    expect(settingEntity.create('o', { review_day: 1, review_time: '09:00' })).toMatchObject({ reviewDay: 1, reviewTime: '09:00' });
    expect(settingEntity.fieldToKey).toMatchObject({ review_day: 'reviewDay', review_time: 'reviewTime' });
  });
});
