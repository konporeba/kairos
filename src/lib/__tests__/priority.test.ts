import { marksFromPriority, quadrantOf, urgentUntil } from '@/lib/priority';

// Device-local. 2026-12-18 is a Friday.
const day = (d: number, m = 12) => new Date(2026, m - 1, d, 12, 0);
const FRIDAY = day(18);
const open = { important: null, urgent: null, dueDate: null, completedAt: null };
const due = (dueDate: string, now: Date, over = {}) => quadrantOf({ ...open, dueDate, ...over }, now);

describe('urgentUntil', () => {
  it('counts today and the next working day, skipping weekends', () => {
    expect(urgentUntil(day(14))).toBe('2026-12-15'); // Mon → Tue
    expect(urgentUntil(FRIDAY)).toBe('2026-12-21'); // Fri → Mon
    expect(urgentUntil(day(19))).toBe('2026-12-22'); // Sat → Tue
    expect(urgentUntil(day(20))).toBe('2026-12-22'); // Sun → Tue
  });
});

describe('quadrantOf', () => {
  it('on a Friday, a weekend or Monday due date is urgent and Tuesday is not', () => {
    for (const d of ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']) {
      expect(due(d, FRIDAY)).toMatchObject({ urgent: true, urgentReason: 'due-soon', quadrant: 3 });
    }
    expect(due('2026-12-22', FRIDAY)).toMatchObject({ urgent: false, urgentReason: null, quadrant: 4 });
  });

  it('on a Saturday, Monday and Tuesday are urgent, Wednesday is not', () => {
    expect(due('2026-12-22', day(19)).urgent).toBe(true);
    expect(due('2026-12-23', day(19)).urgent).toBe(false);
  });

  it('overdue is urgent; no due date is not', () => {
    expect(due('2026-12-10', FRIDAY)).toMatchObject({ urgent: true, urgentReason: 'overdue' });
    expect(quadrantOf(open, FRIDAY)).toMatchObject({ urgent: false, important: false, quadrant: 4 });
  });

  it('the owner\'s marks override the due date', () => {
    expect(due('2026-12-18', FRIDAY, { urgent: false })).toMatchObject({ urgent: false, urgentReason: null });
    expect(quadrantOf({ ...open, urgent: true }, FRIDAY)).toMatchObject({ urgent: true, urgentReason: 'marked' });
    expect(due('2026-12-18', FRIDAY, { important: true })).toMatchObject({ quadrant: 1 });
    expect(due('2027-01-30', FRIDAY, { important: true })).toMatchObject({ quadrant: 2 });
    expect(due('2027-01-30', FRIDAY, { important: false, urgent: true })).toMatchObject({ quadrant: 3 });
  });

  it('an unmarked task in an active project is important; the owner\'s own mark wins', () => {
    const inProject = { ...open, inActiveProject: true };
    expect(quadrantOf(open, FRIDAY)).toMatchObject({ quadrant: 4, importantReason: null });
    expect(quadrantOf(inProject, FRIDAY)).toMatchObject({ quadrant: 2, importantReason: 'project' });
    expect(quadrantOf({ ...inProject, dueDate: '2026-12-18' }, FRIDAY)).toMatchObject({ quadrant: 1, importantReason: 'project' });
    expect(quadrantOf({ ...inProject, important: false }, FRIDAY)).toMatchObject({ quadrant: 4, importantReason: null });
    expect(quadrantOf({ ...inProject, important: true }, FRIDAY)).toMatchObject({ quadrant: 2, importantReason: 'marked' });
  });

  it('a completed task is not urgent by its date', () => {
    expect(due('2026-12-10', FRIDAY, { completedAt: '2026-12-18T09:00:00Z' }).urgent).toBe(false);
  });

  it('treats missing fields from older stored rows as unmarked', () => {
    expect(quadrantOf({ dueDate: null, completedAt: null } as never, FRIDAY).quadrant).toBe(4);
  });
});

describe('marksFromPriority', () => {
  it('converts S-01 priorities like the server', () => {
    expect(marksFromPriority(3, true)).toEqual({ important: true, urgent: true });
    expect(marksFromPriority(2, false)).toEqual({ important: true, urgent: null });
    expect(marksFromPriority(1, false)).toEqual({ important: false, urgent: null });
    expect(marksFromPriority(0, true)).toEqual({});
    expect(marksFromPriority(0, false)).toEqual({ important: null, urgent: null });
  });
});
