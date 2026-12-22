import { homeAreaOf, homeAreaProblem, researchRadiusOf, settingEntity, settingsOf, timeZoneOf } from '@/lib/settings';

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

describe('home area and research radius (S-28)', () => {
  it('defaults to no area and 25 km before any settings or on older device rows', () => {
    expect(settingsOf([], 'o')).toMatchObject({ homeArea: null, researchRadiusKm: 25 });
    const old = { ...settingsOf([], 'o'), homeArea: undefined, researchRadiusKm: undefined } as unknown as ReturnType<typeof settingsOf>;
    expect(settingEntity.normalise!(old)).toMatchObject({ homeArea: null, researchRadiusKm: 25 });
  });

  it('reads and creates them from server fields; a blank area is none, an unknown radius 25 km', () => {
    expect(settingEntity.fromRow({ id: 'o', home_area: 'Kraków, Podgórze', research_radius_km: 10 })).toMatchObject({ homeArea: 'Kraków, Podgórze', researchRadiusKm: 10 });
    expect(settingEntity.fromRow({ id: 'o', home_area: '  ', research_radius_km: 30 })).toMatchObject({ homeArea: null, researchRadiusKm: 25 });
    expect(settingEntity.create('o', { home_area: null, research_radius_km: 50 })).toMatchObject({ homeArea: null, researchRadiusKm: 50 });
    expect(settingEntity.fieldToKey).toMatchObject({ home_area: 'homeArea', research_radius_km: 'researchRadiusKm' });
    expect(settingEntity.columns).toContain('home_area, research_radius_km');
  });

  it('tidies a typed area as the server does and refuses one over 120 characters', () => {
    expect(homeAreaOf('  Kraków,   Podgórze ')).toBe('Kraków, Podgórze');
    expect(homeAreaOf('')).toBeNull();
    expect(homeAreaOf(7)).toBeNull();
    expect(homeAreaProblem('Kraków')).toBeNull();
    expect(homeAreaProblem('   ')).toBeNull();
    expect(homeAreaProblem('x'.repeat(121))).toMatch(/120/);
    expect(homeAreaProblem(` ${'x'.repeat(120)} `)).toBeNull();
  });

  it('keeps only 10, 25 or 50 km', () => {
    expect(researchRadiusOf(10)).toBe(10);
    expect(researchRadiusOf('50')).toBe(50);
    expect(researchRadiusOf(0)).toBe(25);
    expect(researchRadiusOf(null)).toBe(25);
  });
});
