import { connectionFromRow, connectionText, signInResultText } from '@/lib/wispr-connection';

const now = new Date('2026-12-20T15:00:00');

describe('connectionFromRow', () => {
  it('reads a status row', () => {
    expect(connectionFromRow({ status: 'connected', connected_at: '2026-12-20T09:00:00Z', checked_at: null })).toEqual({
      status: 'connected',
      connectedAt: new Date('2026-12-20T09:00:00Z'),
      checkedAt: null,
    });
  });

  it('treats no row or an unknown status as not connected', () => {
    expect(connectionFromRow(null)).toBeNull();
    expect(connectionFromRow({ status: 'weird', connected_at: '2026-12-20T09:00:00Z' })).toBeNull();
  });
});

describe('connectionText', () => {
  const connected = { status: 'connected' as const, connectedAt: new Date('2026-12-20T09:00:00'), checkedAt: null };

  it('says when Kairos is not connected or the sign-in expired', () => {
    expect(connectionText(null, now)).toBe('Not connected');
    expect(connectionText({ ...connected, status: 'expired' }, now)).toBe('Sign-in expired');
  });

  it('says connected before the first check', () => {
    expect(connectionText(connected, now)).toBe('Connected · not checked yet');
  });

  it('shows the time of a check today and the day of an older one', () => {
    expect(connectionText({ ...connected, checkedAt: new Date('2026-12-20T14:40:00') }, now)).toMatch(/^Connected · checked .*40/);
    expect(connectionText({ ...connected, checkedAt: new Date('2026-12-18T14:40:00') }, now)).toMatch(/18/);
  });
});

describe('signInResultText', () => {
  it('answers the two results and ignores anything else', () => {
    expect(signInResultText('connected')).toMatch(/connected/);
    expect(signInResultText('failed')).toMatch(/didn't finish/);
    expect(signInResultText('<script>')).toBeNull();
    expect(signInResultText(undefined)).toBeNull();
  });
});
