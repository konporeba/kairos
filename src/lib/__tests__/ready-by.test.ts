import type { Forecast } from '@/lib/forecast';
import { activePromise, canSetDue, promisesInTrouble, promiseStatus, rangeLabel, type ReadyByShare, readyByShareEntity, readyByText } from '@/lib/ready-by';
import { type Change, overlay } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

const PROMISED = '2026-12-31'; // Thursday
const SETTINGS = { workDays: [1, 2, 3, 4, 5] };

function share(id: string, over: Partial<ReadyByShare> = {}): ReadyByShare {
  return {
    id,
    taskId: 'a',
    earlyOn: '2026-12-29',
    lateOn: PROMISED,
    confidence: 'medium',
    sharedAt: '2026-12-21T09:00:00.000Z',
    withdrawnAt: null,
    fieldEditedAt: {},
    fieldSource: {},
    ...over,
  };
}

const range = (early: string, late: string): Forecast => ({ kind: 'range', early, late, confidence: 'medium', reason: '' });

describe('activePromise', () => {
  it("is the task's newest share that was not withdrawn", () => {
    const old = share('1');
    const newer = share('2', { sharedAt: '2026-12-22T09:00:00.000Z' });
    const other = share('3', { taskId: 'b', sharedAt: '2026-12-23T09:00:00.000Z' });
    expect(activePromise('a', [newer, old, other])?.id).toBe('2');
    expect(activePromise('a', [old, { ...newer, withdrawnAt: '2026-12-22T09:01:00.000Z' }])?.id).toBe('1');
    expect(activePromise('a', [{ ...old, withdrawnAt: '2026-12-22T09:01:00.000Z' }])).toBeNull();
    expect(activePromise('c', [old, newer, other])).toBeNull();
  });

  it('compares instants, whatever their format, and breaks a tie by id', () => {
    const device = share('1', { sharedAt: '2026-12-21T09:00:00.500Z' });
    const server = share('2', { sharedAt: '2026-12-21T09:00:00+00:00' });
    expect(activePromise('a', [device, server])?.id).toBe('1');
    const twins = [share('1'), share('2')];
    expect(activePromise('a', twins)?.id).toBe('2');
    expect(activePromise('a', [...twins].reverse())?.id).toBe('2');
  });
});

describe('promiseStatus', () => {
  const status = (forecast: Forecast | null, today = '2026-12-28') => promiseStatus({ lateOn: PROMISED }, forecast, today, SETTINGS);

  it('is tight when only the bad case misses, at risk when the good case does too', () => {
    expect(status(range('2026-12-30', '2027-01-04'))).toBe('tight');
    expect(status(range('2027-01-04', '2027-01-06'))).toBe('at-risk');
    expect(status(range('2026-12-29', '2026-12-30'))).toBe('on-track');
  });

  it('counts the promised day itself as on time', () => {
    expect(status(range(PROMISED, PROMISED))).toBe('on-track');
    expect(status(range(PROMISED, '2027-01-01'))).toBe('tight');
    expect(status(range(PROMISED, PROMISED), PROMISED)).toBe('on-track');
    expect(status(range('2027-01-01', '2027-01-01'), '2027-01-01')).toBe('missed');
  });

  it('is at risk when too far, unless the good case still makes it', () => {
    expect(status({ kind: 'too-far', early: null })).toBe('at-risk');
    expect(status({ kind: 'too-far', early: '2027-01-04' })).toBe('at-risk');
    expect(status({ kind: 'too-far', early: '2026-12-30' })).toBe('tight');
  });

  it('warns about a waiting task from the last work day before', () => {
    const waiting: Forecast = { kind: 'waiting', name: 'Anna' };
    expect(status(waiting, '2026-12-29')).toBe('on-track');
    expect(status(waiting, '2026-12-30')).toBe('at-risk');
    expect(status(waiting, '2027-01-01')).toBe('missed');
    // Promised for Monday 28: from Friday 25 on, over the weekend.
    const monday = (today: string) => promiseStatus({ lateOn: '2026-12-28' }, waiting, today, SETTINGS);
    expect(monday('2026-12-24')).toBe('on-track');
    expect(monday('2026-12-25')).toBe('at-risk');
    expect(monday('2026-12-26')).toBe('at-risk');
  });

  it('has nothing to say about a finished task', () => {
    expect(status(null, '2027-02-01')).toBe('on-track');
  });
});

describe('promisesInTrouble', () => {
  const task = (id: string, over: Partial<Task> = {}) => ({ id, completedAt: null, deletedAt: null, ...over }) as Task;
  const late = range('2027-01-04', '2027-01-06');
  const list = (tasks: Task[], shares: ReadyByShare[], forecast: (t: Task) => Forecast | null = () => late, today = '2026-12-28') =>
    promisesInTrouble(tasks, shares, forecast, today, SETTINGS).map((p) => [p.task.id, p.status]);

  it('lists at-risk and missed promises, earliest promised day first', () => {
    const shares = [share('1', { taskId: 'a' }), share('2', { taskId: 'b', lateOn: '2026-12-22' }), share('3', { taskId: 'c', lateOn: '2026-12-30' })];
    expect(list([task('a'), task('b'), task('c'), task('d')], shares)).toEqual([['b', 'missed'], ['c', 'at-risk'], ['a', 'at-risk']]);
  });

  it('leaves out tight and on-track promises', () => {
    expect(list([task('a')], [share('1')], () => range('2026-12-30', '2027-01-04'))).toEqual([]);
    expect(list([task('a')], [share('1')], () => range('2026-12-29', '2026-12-30'))).toEqual([]);
  });

  it('leaves out withdrawn promises, and a new promise replaces the old one', () => {
    expect(list([task('a')], [share('1', { withdrawnAt: '2026-12-22T09:00:00.000Z' })])).toEqual([]);
    const renewed = share('2', { lateOn: '2027-01-06', sharedAt: '2026-12-28T09:00:00.000Z' });
    expect(list([task('a')], [share('1'), renewed])).toEqual([]);
  });

  it('leaves out completed and deleted tasks, and a reopened one comes back', () => {
    const at = '2026-12-28T09:00:00.000Z';
    expect(list([task('a', { completedAt: at })], [share('1')])).toEqual([]);
    expect(list([task('a', { deletedAt: at })], [share('1')])).toEqual([]);
    expect(list([task('a', { completedAt: null })], [share('1')])).toEqual([['a', 'at-risk']]);
  });

  it('forecasts only tasks with a promise', () => {
    const forecast = jest.fn(() => late);
    list([task('a'), task('b'), task('c')], [share('1')], forecast);
    expect(forecast).toHaveBeenCalledTimes(1);
  });
});

describe('readyByText', () => {
  const text = (early: string, late: string, language: 'pl' | 'en', confidence: 'high' | 'medium' | 'low' = 'medium') =>
    readyByText(language === 'pl' ? 'Umowa' : 'Contract', { early, late, confidence }, language);

  it('names the month once within a month', () => {
    expect(text('2026-12-29', PROMISED, 'pl')).toBe('Umowa: gotowe między wt. 29 a czw. 31 grudnia (pewność: średnia)');
    expect(text('2026-12-29', PROMISED, 'en')).toBe('Contract: ready between Tue 29 and Thu 31 Dec (medium confidence)');
  });

  it('names both months across months', () => {
    expect(text('2026-12-30', '2027-01-04', 'pl')).toBe('Umowa: gotowe między śr. 30 grudnia a pon. 4 stycznia (pewność: średnia)');
    expect(text('2026-12-30', '2027-01-04', 'en')).toBe('Contract: ready between Wed 30 Dec and Mon 4 Jan (medium confidence)');
  });

  it('gives one day when both ends are the same', () => {
    expect(text('2026-12-29', '2026-12-29', 'pl', 'high')).toBe('Umowa: gotowe: wt. 29 grudnia (pewność: wysoka)');
    expect(text('2026-12-29', '2026-12-29', 'en', 'high')).toBe('Contract: ready on Tue 29 Dec (high confidence)');
    expect(text('2026-12-29', '2026-12-29', 'pl', 'low')).toContain('(pewność: niska)');
    expect(text('2026-12-29', '2026-12-29', 'en', 'low')).toContain('(low confidence)');
  });

  it('has every weekday and month in both languages', () => {
    const one = (date: string, language: 'pl' | 'en') => text(date, date, language).replace(/^.*?(?:gotowe: |ready on )| \(.*$/g, '');
    const week = Array.from({ length: 7 }, (_, i) => `2026-12-${21 + i}`);
    expect(week.map((d) => one(d, 'pl').split(' ')[0])).toEqual(['pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.', 'niedz.']);
    expect(week.map((d) => one(d, 'en').split(' ')[0])).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    const months = Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}-10`);
    expect(months.map((d) => one(d, 'pl').split(' ')[2])).toEqual([
      'stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia',
    ]);
    expect(months.map((d) => one(d, 'en').split(' ')[2])).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
  });
});

describe('rangeLabel', () => {
  it('names the month once, both months, or one day', () => {
    expect(rangeLabel({ early: '2026-12-29', late: PROMISED })).toBe('Tue 29 – Thu 31 Dec');
    expect(rangeLabel({ early: '2026-12-30', late: '2027-01-04' })).toBe('Wed 30 Dec – Mon 4 Jan');
    expect(rangeLabel({ early: PROMISED, late: PROMISED })).toBe('Thu 31 Dec');
  });
});

describe('canSetDue', () => {
  const can = (dueDate: string | null, startDate: string | null = null, today = '2026-12-28') => canSetDue({ dueDate, startDate }, PROMISED, today);

  it('is offered with no due date or a later one only', () => {
    expect(can(null)).toBe(true);
    expect(can('2027-01-01')).toBe(true);
    expect(can(PROMISED)).toBe(false);
    expect(can('2026-12-30')).toBe(false);
  });

  it('is not offered for a day that passed or is before the start', () => {
    expect(can(null, null, PROMISED)).toBe(true);
    expect(can(null, null, '2027-01-01')).toBe(false);
    expect(can(null, PROMISED)).toBe(true);
    expect(can(null, '2027-01-02')).toBe(false);
  });
});

describe('readyByShareEntity', () => {
  const change = (fields: Record<string, unknown>, edited_at = '2026-12-21T09:00:00.000Z'): Change => ({
    id: `c-${edited_at}`, entity: 'ready_by_share', row_id: '1', edited_at, source: 'owner', fields,
  });
  const fields = { task_id: 'a', early_on: '2026-12-29', late_on: PROMISED, confidence: 'medium', shared_at: '2026-12-21T09:00:00.000Z' };

  it('refuses a share that lacks what the server needs, and never puts early after late', () => {
    expect(overlay(readyByShareEntity, [], [change({ ...fields, confidence: 'sure' })])).toEqual([]);
    expect(overlay(readyByShareEntity, [], [change({ ...fields, late_on: null })])).toEqual([]);
    expect(overlay(readyByShareEntity, [], [change({ ...fields, early_on: '2027-01-05' })])[0]).toMatchObject({ earlyOn: PROMISED, lateOn: PROMISED });
  });

  it('changes only whether it was shared', () => {
    const later = change({ late_on: '2027-02-01', withdrawn_at: '2026-12-21T10:00:00.000Z' }, '2026-12-21T10:00:00.000Z');
    expect(overlay(readyByShareEntity, [], [change(fields), later])[0]).toMatchObject({ lateOn: PROMISED, withdrawnAt: '2026-12-21T10:00:00.000Z' });
  });
});
