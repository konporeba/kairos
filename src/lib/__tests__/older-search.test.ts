import { olderQueryOf } from '@/hooks/use-older-search';

jest.mock('@/lib/supabase', () => ({ supabase: {} }));

describe('olderQueryOf', () => {
  it('sends plain words only once they hold 2 characters (as the server requires)', () => {
    expect(olderQueryOf('r')).toBeNull();
    expect(olderQueryOf('  ')).toBeNull();
    expect(olderQueryOf('—')).toBeNull();
    expect(olderQueryOf('Żółty  klucz')).toBe('zolty klucz');
    expect(olderQueryOf('a b')).toBe('a b');
  });
});
