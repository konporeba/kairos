import {
  addDays,
  canMoveRollover,
  daysBetween,
  historyOf,
  moveToChoices,
  moveToDate,
  ordinal,
  type Postponement,
  postponeStats,
  postponementEntity,
  rolloverReason,
  statsByTask,
} from '@/lib/postponements';

const T = 'task-1';
let seq = 0;
const p = (over: Partial<Postponement>): Postponement => {
  seq += 1;
  return {
    id: `p-${String(seq).padStart(3, '0')}`,
    taskId: T,
    fromDate: '2026-12-15',
    toDate: '2026-12-16',
    kind: 'auto',
    reason: null,
    aiChangeId: null,
    rescheduledAt: null,
    createdAt: `2026-12-16T00:05:${String(seq).padStart(2, '0')}Z`,
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
};

/** Three nightly roll-overs: Mon → Tue → Wed → Thu. */
const threeRollovers = () => [
  p({ fromDate: '2026-12-14', toDate: '2026-12-15', createdAt: '2026-12-15T00:05:00Z', reason: 'Moved from Mon 14 Dec — not done' }),
  p({ fromDate: '2026-12-15', toDate: '2026-12-16', createdAt: '2026-12-16T00:05:00Z', reason: 'Moved from Tue 15 Dec — not done' }),
  p({ fromDate: '2026-12-16', toDate: '2026-12-17', createdAt: '2026-12-17T00:05:00Z', reason: 'Moved from Wed 16 Dec — not done' }),
];

describe('postponementEntity', () => {
  it('reads a server row; the device never creates one', () => {
    const row = postponementEntity.fromRow({
      id: 'x',
      task_id: T,
      from_date: '2026-12-15',
      to_date: '2026-12-19',
      kind: 'owner',
      reason: null,
      ai_change_id: null,
      rescheduled_at: null,
      created_at: '2026-12-19T09:00:00Z',
      updated_at: '2026-12-19T09:00:00Z',
    });
    expect(row).toMatchObject({ taskId: T, fromDate: '2026-12-15', toDate: '2026-12-19', kind: 'owner', fieldEditedAt: {} });
    expect(postponementEntity.create('x', {})).toBeNull();
    expect(postponementEntity.keep(row, new Date('2027-12-01'))).toBe(true);
  });
});

describe('postponeStats', () => {
  it('counts three daily roll-overs as 3 postponements, 3 days — chronic', () => {
    expect(postponeStats(T, threeRollovers())).toEqual({ count: 3, days: 3, chronic: true });
  });

  it('counts an owner move Mon → Wed as 1, 2 days', () => {
    expect(postponeStats(T, [p({ kind: 'owner', fromDate: '2026-12-14', toDate: '2026-12-16' })])).toEqual({
      count: 1,
      days: 2,
      chronic: false,
    });
  });

  it('counts a rescheduled roll-over (Mon → today → Fri) once, with the days to Friday', () => {
    const moved = p({ fromDate: '2026-12-14', toDate: '2026-12-18', rescheduledAt: '2026-12-16T08:00:00Z' });
    expect(postponeStats(T, [moved])).toEqual({ count: 1, days: 4, chronic: false });
  });

  it('is chronic at exactly 3, not at 2', () => {
    expect(postponeStats(T, threeRollovers().slice(0, 2)).chronic).toBe(false);
    expect(postponeStats(T, threeRollovers()).chronic).toBe(true);
  });

  it('ignores other tasks and is zero without postponements', () => {
    expect(postponeStats(T, [p({ taskId: 'other' })])).toEqual({ count: 0, days: 0, chronic: false });
  });
});

describe('rolloverReason', () => {
  it('shows on the day of the roll-over, with the ordinal and total days', () => {
    expect(rolloverReason(T, '2026-12-17', threeRollovers())).toBe('Moved from Wed 16 Dec — not done · 3rd postponement, 3 days late');
  });

  it('builds the wording when the server sent no reason', () => {
    expect(rolloverReason(T, '2026-12-16', [p({ fromDate: '2026-12-15', toDate: '2026-12-16' })])).toBe(
      'Moved from Tue 15 Dec — not done · 1st postponement, 1 day late',
    );
  });

  it('is null on other days, after Move to…, and after a later owner move', () => {
    const rollovers = threeRollovers();
    expect(rolloverReason(T, '2026-12-18', rollovers)).toBeNull();
    expect(rolloverReason(T, '2026-12-16', [p({ toDate: '2026-12-16', rescheduledAt: null }), p({ kind: 'owner', fromDate: '2026-12-16', toDate: '2026-12-20', createdAt: '2026-12-16T09:00:00Z' })])).toBeNull();
    expect(rolloverReason(T, '2026-12-16', [p({ toDate: '2026-12-19', rescheduledAt: '2026-12-16T08:00:00Z' })])).toBeNull();
  });
});

describe('canMoveRollover', () => {
  it('offers Move to… only on the roll-over day, while the task sits on that date', () => {
    expect(canMoveRollover(T, '2026-12-17', threeRollovers())).toBe(true);
    expect(canMoveRollover(T, '2026-12-18', threeRollovers())).toBe(false);
    expect(canMoveRollover(T, '2026-12-16', [p({ toDate: '2026-12-19', rescheduledAt: '2026-12-16T08:00:00Z' })])).toBe(false);
    expect(canMoveRollover(T, '2026-12-16', [p({ kind: 'owner' })])).toBe(false);
  });
});

describe('historyOf', () => {
  it('lists moves newest first, saying who moved it', () => {
    const rows = [
      p({ kind: 'owner', fromDate: '2026-12-10', toDate: '2026-12-14', createdAt: '2026-12-09T10:00:00Z' }),
      p({ fromDate: '2026-12-14', toDate: '2026-12-15', createdAt: '2026-12-15T00:05:00Z' }),
      p({ fromDate: '2026-12-15', toDate: '2026-12-18', createdAt: '2026-12-16T00:05:00Z', rescheduledAt: '2026-12-16T08:00:00Z' }),
    ];
    expect(historyOf(T, rows).map((h) => [h.by, h.days])).toEqual([
      ['rolled over, then you chose Fri 18 Dec', 3],
      ['rolled over', 1],
      ['by you', 4],
    ]);
  });

  it('reads the same list again without changing it (the grouping is shared)', () => {
    const rows = [
      p({ id: 'b', fromDate: '2026-12-14', toDate: '2026-12-15', createdAt: '2026-12-15T00:05:00Z' }),
      p({ id: 'a', kind: 'owner', fromDate: '2026-12-10', toDate: '2026-12-14', createdAt: '2026-12-09T10:00:00Z' }),
    ];
    const first = historyOf(T, rows).map((h) => h.id);
    expect(historyOf(T, rows).map((h) => h.id)).toEqual(first);
    expect(first).toEqual(['b', 'a']);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(rolloverReason(T, '2026-12-15', rows)).toMatch(/^Moved from .* · 2nd postponement, 5 days late$/);
  });
});

describe('helpers', () => {
  it('writes ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ]);
  });

  it('counts whole days across months', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
  });
});

describe('Move to…', () => {
  it('offers tomorrow and the next Monday', () => {
    expect(moveToChoices('2026-12-19')).toEqual({ tomorrow: '2026-12-20', nextMonday: '2026-12-21' }); // Saturday
    expect(moveToChoices('2026-12-21')).toEqual({ tomorrow: '2026-12-22', nextMonday: '2026-12-28' }); // Monday
    expect(moveToChoices('2026-12-20')).toEqual({ tomorrow: '2026-12-21', nextMonday: '2026-12-21' }); // Sunday
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('reads a typed date, from tomorrow on only', () => {
    const now = new Date(2026, 11, 19, 10, 0); // Saturday 19 Dec
    expect(moveToDate('in 3 days', now, '2026-12-19')).toEqual({ date: '2026-12-22' });
    expect(moveToDate('today', now, '2026-12-19')).toEqual({ problem: 'Pick a day from tomorrow on.' });
    expect(moveToDate('banana', now, '2026-12-19')).toHaveProperty('problem');
    expect(moveToDate('', now, '2026-12-19')).toHaveProperty('problem');
  });
});

describe('statsByTask', () => {
  it('indexes stats per task and reuses the result for the same list', () => {
    const rows = [...threeRollovers(), p({ taskId: 'task-2', kind: 'owner' })];
    const index = statsByTask(rows);
    expect(index.get(T)).toEqual({ count: 3, days: 3, chronic: true });
    expect(index.get('task-2')?.count).toBe(1);
    expect(index.get('none')).toBeUndefined();
    expect(statsByTask(rows)).toBe(index);
  });
});
