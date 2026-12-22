import { addStep, fromAi, MAX_SAVED_STEPS, moveStep, removeStep, rename, setDate, toSave } from '@/lib/breakdown';

const ai = { model: 'claude-haiku-5-5', steps: [{ title: 'Find a service nearby' }, { title: ' Call and book ' }, { title: '  ' }] };

describe('breakdown proposal (S-21)', () => {
  it('dates only the first step, with the task due date', () => {
    const p = fromAi(ai, '2026-12-22');
    expect(p.model).toBe('claude-haiku-5-5');
    expect(p.steps.map((s) => [s.title, s.dueDate])).toEqual([
      ['Find a service nearby', '2026-12-22'],
      ['Call and book', null],
    ]);
  });

  it('a task with no due date gives undated steps', () => {
    expect(fromAi(ai, null).steps.every((s) => s.dueDate === null)).toBe(true);
  });

  it('no AI answer, or no steps, is the owner\'s own proposal with one blank row', () => {
    for (const p of [fromAi(null, '2026-12-22'), fromAi({ model: 'm', steps: [] }, '2026-12-22')]) {
      expect(p.model).toBeNull();
      expect(p.steps.map((s) => [s.title, s.dueDate])).toEqual([['', '2026-12-22']]);
    }
  });

  it('edits: rename, re-date, remove, add, move', () => {
    let p = fromAi(ai, '2026-12-22');
    const [first, second] = p.steps;
    p = rename(p, second.key, 'Call Jan and book');
    p = setDate(p, first.key, null);
    p = moveStep(p, second.key, -1);
    expect(p.steps.map((s) => [s.title, s.dueDate])).toEqual([
      ['Call Jan and book', null],
      ['Find a service nearby', null],
    ]);
    expect(moveStep(p, p.steps[0].key, -1)).toBe(p);
    p = removeStep(p, first.key);
    expect(p.steps).toHaveLength(1);
    p = addStep(p);
    expect(p.steps[1].title).toBe('');
  });

  it('never more steps than one save takes', () => {
    let p = fromAi(null, null);
    for (let i = 0; i < 20; i++) p = addStep(p);
    expect(p.steps).toHaveLength(MAX_SAVED_STEPS);
  });

  it('saves without blank titles, whitespace collapsed', () => {
    let p = fromAi(ai, '2026-12-22');
    p = addStep(p);
    p = rename(p, p.steps[1].key, '  Call   and book  ');
    expect(toSave(p)).toEqual([
      { title: 'Find a service nearby', dueDate: '2026-12-22' },
      { title: 'Call and book', dueDate: null },
    ]);
    expect(toSave(fromAi(null, null))).toEqual([]);
  });
});
