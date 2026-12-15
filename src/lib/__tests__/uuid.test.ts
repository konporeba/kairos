import { randomUuid } from '@/lib/uuid';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('randomUuid', () => {
  it('uses randomUUID when available', () => {
    expect(randomUuid({ randomUUID: () => 'from-native' })).toBe('from-native');
  });

  it('falls back to getRandomValues without randomUUID (insecure context)', () => {
    const id = randomUuid({ getRandomValues: (b) => b.fill(0xff) });
    expect(id).toMatch(V4);
    expect(id).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('falls back when randomUUID throws', () => {
    const id = randomUuid({
      randomUUID: () => {
        throw new Error('insecure context');
      },
      getRandomValues: (b) => b.fill(0),
    });
    expect(id).toBe('00000000-0000-4000-8000-000000000000');
  });

  it('still makes distinct v4 ids with no crypto at all', () => {
    const ids = Array.from({ length: 1000 }, () => randomUuid({}));
    expect(new Set(ids).size).toBe(1000);
    for (const id of ids) expect(id).toMatch(V4);
  });
});
