import {
  isLockableDevice,
  LOCK_AFTER_MS,
  parseEnrollment,
  shouldLockOnLaunch,
  shouldLockOnResume,
} from '@/lib/lock-policy';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
const MAC_SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15';
const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

describe('isLockableDevice', () => {
  it('locks iPhone and iPad browsers', () => {
    expect(isLockableDevice({ os: 'web', userAgent: IPHONE_UA, maxTouchPoints: 5 })).toBe(true);
    expect(isLockableDevice({ os: 'web', userAgent: IPAD_UA, maxTouchPoints: 5 })).toBe(true);
  });

  it('detects iPadOS reporting a Mac user agent with touch', () => {
    expect(isLockableDevice({ os: 'web', userAgent: MAC_SAFARI_UA, maxTouchPoints: 5 })).toBe(true);
  });

  it('never locks desktop browsers', () => {
    expect(isLockableDevice({ os: 'web', userAgent: MAC_SAFARI_UA, maxTouchPoints: 0 })).toBe(false);
    expect(isLockableDevice({ os: 'web', userAgent: WINDOWS_UA, maxTouchPoints: 0 })).toBe(false);
    expect(isLockableDevice({ os: 'web' })).toBe(false);
  });

  it('treats the native iOS app as lockable and Android as not', () => {
    expect(isLockableDevice({ os: 'ios' })).toBe(true);
    expect(isLockableDevice({ os: 'android' })).toBe(false);
  });
});

describe('shouldLockOnLaunch', () => {
  it('locks an enrolled iPhone on a fresh launch', () => {
    expect(shouldLockOnLaunch({ lockable: true, enrolled: true })).toBe(true);
  });

  it('never locks when not enrolled or on desktop', () => {
    expect(shouldLockOnLaunch({ lockable: true, enrolled: false })).toBe(false);
    expect(shouldLockOnLaunch({ lockable: false, enrolled: true })).toBe(false);
  });
});

describe('shouldLockOnResume', () => {
  const hiddenAt = 1_000_000;
  const resume = (awayMs: number, overrides: { lockable?: boolean; enrolled?: boolean } = {}) =>
    shouldLockOnResume({ lockable: true, enrolled: true, hiddenAt, now: hiddenAt + awayMs, ...overrides });

  it('uses a five-minute threshold', () => {
    expect(LOCK_AFTER_MS).toBe(300_000);
  });

  it('stays unlocked after a quick app switch (10 s)', () => {
    expect(resume(10_000)).toBe(false);
  });

  it('stays unlocked at 4:59', () => {
    expect(resume(4 * 60_000 + 59_000)).toBe(false);
  });

  it('stays unlocked at exactly 5:00', () => {
    expect(resume(5 * 60_000)).toBe(false);
  });

  it('locks at 5:01', () => {
    expect(resume(5 * 60_000 + 1_000)).toBe(true);
  });

  it('never locks on desktop or when not enrolled', () => {
    expect(resume(60 * 60_000, { lockable: false })).toBe(false);
    expect(resume(60 * 60_000, { enrolled: false })).toBe(false);
  });

  it('does not lock when the app was never hidden', () => {
    expect(shouldLockOnResume({ lockable: true, enrolled: true, hiddenAt: null, now: hiddenAt })).toBe(false);
  });
});

describe('parseEnrollment', () => {
  const owner = 'a0000000-0000-4000-8000-000000000001';
  const record = JSON.stringify({ ownerId: owner, credentialId: 'cred-123', createdAt: '2026-12-13T10:00:00Z' });

  it('returns the enrolment for the signed-in owner', () => {
    expect(parseEnrollment(record, owner)).toEqual({
      ownerId: owner,
      credentialId: 'cred-123',
      createdAt: '2026-12-13T10:00:00Z',
    });
  });

  it('ignores an enrolment keyed to a different owner uid', () => {
    expect(parseEnrollment(record, 'b0000000-0000-4000-8000-000000000002')).toBeNull();
  });

  it('ignores missing or malformed records', () => {
    expect(parseEnrollment(null, owner)).toBeNull();
    expect(parseEnrollment('not json', owner)).toBeNull();
    expect(parseEnrollment(JSON.stringify({ ownerId: owner, credentialId: '' }), owner)).toBeNull();
  });
});
