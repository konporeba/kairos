import { foldName, meansOwner, waitingForOwner } from '@/lib/owner-names';

describe('owner names', () => {
  it('folds case, diacritics and punctuation', () => {
    expect(foldName('  Konrad  Poręba ')).toBe('konrad poreba');
    expect(foldName('Łukasz')).toBe('lukasz');
    expect(foldName('Konrad P.')).toBe('konrad p');
  });

  it('knows the owner by full name, a shortened last name or the first name alone', () => {
    const owners = ['Konrad Poręba'];
    expect(meansOwner('Konrad Poreba', owners)).toBe(true);
    expect(meansOwner('konrad p.', owners)).toBe(true);
    expect(meansOwner('Konrad', owners)).toBe(true);
    expect(meansOwner('Konrad Nowak', owners)).toBe(false);
    expect(meansOwner('Anna', owners)).toBe(false);
    expect(meansOwner('', owners)).toBe(false);
  });

  it('finds open tasks waiting for the owner', () => {
    const t = (waitingFor: string | null, completedAt: string | null = null) => ({ waitingFor, completedAt, deletedAt: null });
    const tasks = [t('Konrad Poreba'), t('Anna'), t(null), t('Konrad', '2026-12-20T10:00:00Z')];
    expect(waitingForOwner(tasks, ['Konrad Poręba'])).toEqual([tasks[0]]);
    expect(waitingForOwner(tasks, [])).toEqual([]);
  });
});
