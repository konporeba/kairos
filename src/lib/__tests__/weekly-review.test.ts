import type { Postponement } from '@/lib/postponements';
import type { Project } from '@/lib/projects';
import type { Task } from '@/lib/tasks';
import {
  asOfLabel,
  dayIn,
  headline,
  lateFollowUps,
  mondayOf,
  orderWins,
  quadrantAtCompletion,
  reviewBanner,
  reviewedCount,
  reviewedLine,
  reviewWeek,
  slippedTasks,
  summaryMoment,
} from '@/lib/weekly-review';
import type { WeeklyReview, WinFigure } from '@/lib/weekly-reviews';

const SUNDAY_18 = { reviewDay: 7, reviewTime: '18:00', timeZone: 'Europe/Warsaw' };
const FRIDAY_16 = { reviewDay: 5, reviewTime: '16:00', timeZone: 'Europe/Warsaw' };
const SUMMARISED = [{ summarisedAt: '2027-01-03T17:00:00Z' }];

const task = (id: string, over: Partial<Task> = {}): Task =>
  ({ id, title: id, parentId: null, completedAt: null, deletedAt: null, dueDate: null, important: null, urgent: null, projectId: null, waitingFor: null, followUpOn: null, ...over }) as Task;

const post = (taskId: string, days: number, createdAt: string, i = 0): Postponement => ({
  id: `${taskId}-${createdAt}-${i}`,
  taskId,
  fromDate: '2026-01-01',
  toDate: new Date(Date.parse('2026-01-01T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10),
  kind: 'auto',
  reason: null,
  aiChangeId: null,
  rescheduledAt: null,
  createdAt,
  fieldEditedAt: {},
  fieldSource: {},
});

const review = (weekStart: string, over: Partial<WeeklyReview> = {}): WeeklyReview => ({
  id: `r-${weekStart}`,
  weekStart,
  openedAt: null,
  finishedAt: null,
  summarisedAt: null,
  figures: null,
  summaryText: null,
  summaryStatus: null,
  fieldEditedAt: {},
  fieldSource: {},
  ...over,
});

describe('dayIn and mondayOf', () => {
  it('reads the day in the owner zone, and the Monday of its week', () => {
    expect(dayIn('2027-01-10T23:30:00Z', 'Europe/Warsaw')).toBe('2027-01-11');
    expect(dayIn('2027-01-10T23:30:00Z', 'Mars/Base')).toBe('2027-01-11');
    expect(mondayOf('2027-01-10')).toBe('2027-01-04');
    expect(mondayOf('2027-01-04')).toBe('2027-01-04');
  });
});

describe('summaryMoment (sync.review_moment)', () => {
  it('is the review day at the review time in the owner zone', () => {
    expect(summaryMoment('2027-01-04', SUNDAY_18).toISOString()).toBe('2027-01-10T17:00:00.000Z');
    expect(summaryMoment('2027-01-04', FRIDAY_16).toISOString()).toBe('2027-01-08T15:00:00.000Z');
  });

  it('follows summer time on the DST weekend', () => {
    // Clocks go forward on Sunday 28 March 2027: 18:00 is CEST (UTC+2).
    expect(summaryMoment('2027-03-22', SUNDAY_18).toISOString()).toBe('2027-03-28T16:00:00.000Z');
  });
});

describe('reviewWeek: the week of the latest passed summary moment', () => {
  it('Sunday 17:59 still shows last week; 18:00 shows this week (so far)', () => {
    expect(reviewWeek(new Date('2027-01-10T16:59:00Z'), SUNDAY_18, SUMMARISED)).toEqual({ weekStart: '2026-12-28', soFar: false });
    expect(reviewWeek(new Date('2027-01-10T17:00:00Z'), SUNDAY_18, SUMMARISED)).toEqual({ weekStart: '2027-01-04', soFar: true });
  });

  it('Monday 09:00 after a skipped Sunday still reviews last week', () => {
    expect(reviewWeek(new Date('2027-01-11T08:00:00Z'), SUNDAY_18, SUMMARISED)).toEqual({ weekStart: '2027-01-04', soFar: false });
  });

  it('with a Friday setting, Wednesday reviews last week; Saturday this week, so far', () => {
    expect(reviewWeek(new Date('2027-01-13T10:00:00Z'), FRIDAY_16, SUMMARISED).weekStart).toBe('2027-01-04');
    expect(reviewWeek(new Date('2027-01-16T10:00:00Z'), FRIDAY_16, SUMMARISED)).toEqual({ weekStart: '2027-01-11', soFar: true });
  });

  it('a day moved earlier this week (now passed) shows this week at once', () => {
    // Saturday 16 Jan: moved from Sunday to Friday.
    expect(reviewWeek(new Date('2027-01-16T10:00:00Z'), SUNDAY_18, SUMMARISED).weekStart).toBe('2027-01-04');
    expect(reviewWeek(new Date('2027-01-16T10:00:00Z'), FRIDAY_16, SUMMARISED).weekStart).toBe('2027-01-11');
  });

  it('before any summary exists: this week, so far (an opened row alone does not count)', () => {
    expect(reviewWeek(new Date('2027-01-13T10:00:00Z'), SUNDAY_18, [])).toEqual({ weekStart: '2027-01-11', soFar: true });
    expect(reviewWeek(new Date('2027-01-13T10:00:00Z'), SUNDAY_18, [{ summarisedAt: null }])).toEqual({ weekStart: '2027-01-11', soFar: true });
  });
});

describe('slippedTasks (sync.week_review_figures "slipped")', () => {
  const L = '2027-01-04';
  const at = (day: number) => `2027-01-0${4 + day}T00:05:00+01:00`;
  const tasks = [
    task('a', { title: 'A slipped' }),
    task('b', { title: 'B chronic' }),
    task('c', { title: 'C missed' }),
    task('d', { title: 'D done', completedAt: '2027-01-09T11:00:00Z' }),
    task('e', { title: 'E tie' }),
    task('f', { title: 'F tie' }),
    task('g', { title: 'G slipped far' }),
    task('x', { title: 'Deleted', deletedAt: '2027-01-08T10:00:00Z' }),
    task('parent', { title: 'Parent' }),
    task('sub', { title: 'Sub', parentId: 'parent' }),
  ];
  const posts = [
    post('a', 1, at(1)),
    post('a', 1, at(2)),
    ...[0, 1, 2, 3, 4].map((i) => post('b', 1, `2026-12-2${1 + i}T00:05:00+01:00`, i)),
    post('d', 1, at(3)),
    post('e', 3, at(3)),
    post('f', 3, at(3)),
    post('g', 5, at(4)),
    post('x', 1, at(3)),
    post('sub', 1, at(3)),
  ];

  it('open tasks postponed in the week (not B, C or D), most postpones, then days, then title', () => {
    expect(slippedTasks(tasks, posts, L, 'Europe/Warsaw').map((s) => `${s.task.title} ${s.count} ${s.days}`)).toEqual([
      'A slipped 2 2',
      'G slipped far 1 5',
      'E tie 1 3',
      'F tie 1 3',
    ]);
  });

  it('a postponement belongs to its local day: Sunday 23:30 is last week, Monday 00:10 this week', () => {
    const edge = [post('a', 1, '2027-01-03T22:30:00Z'), post('e', 1, '2027-01-03T23:10:00Z')];
    expect(slippedTasks(tasks, edge, L, 'Europe/Warsaw').map((s) => s.task.id)).toEqual(['e']);
  });
});

describe('lateFollowUps', () => {
  it('counts follow-ups whose day has passed, not one due today', () => {
    const tasks = [
      task('anna', { title: 'Ask Anna', waitingFor: 'Anna', followUpOn: '2027-01-09' }),
      task('ben', { title: 'Ask Ben', waitingFor: 'Ben', followUpOn: '2027-01-10' }),
    ];
    expect(lateFollowUps(tasks, '2027-01-10').map((f) => f.task.id)).toEqual(['anna']);
  });
});

describe('quadrantAtCompletion', () => {
  const projects: Pick<Project, 'id' | 'completedAt' | 'deletedAt'>[] = [
    { id: 'move', completedAt: null, deletedAt: null },
    { id: 'old', completedAt: '2027-01-01T10:00:00Z', deletedAt: null },
    { id: 'later', completedAt: '2027-01-08T10:00:00Z', deletedAt: null },
  ];
  const done = (over: Partial<Task>) => quadrantAtCompletion(task('t', { completedAt: '2027-01-04T11:00:00Z', ...over }), projects, 'Europe/Warsaw');

  it('is as of the completion day (a task due 5 days later was not urgent then)', () => {
    expect(done({ important: true, dueDate: '2027-01-04' })).toBe(1);
    expect(done({ important: true, dueDate: '2027-01-05' })).toBe(1);
    expect(done({ important: true, dueDate: '2027-01-09' })).toBe(2);
    expect(done({ important: false, urgent: true })).toBe(3);
    expect(done({ important: false })).toBe(4);
  });

  it('important through a project active at completion, also one finished later; not one finished before', () => {
    expect(done({ projectId: 'move' })).toBe(2);
    expect(done({ projectId: 'later' })).toBe(2);
    expect(done({ projectId: 'old' })).toBe(4);
    expect(done({ projectId: 'move', important: false })).toBe(4);
  });
});

describe('orderWins', () => {
  const win = (title: string, quadrant: WinFigure['quadrant'], completedAt: string, keptPromise = false): WinFigure => ({
    taskId: title,
    title,
    quadrant,
    keptPromise,
    completedAt,
  });

  it('Q1, then Q2 newest first, then a kept promise, then the rest by title on equal times', () => {
    const wins = [
      win('Zeta', 4, '2027-01-08T11:00:00Z'),
      win('Q2 project', 2, '2027-01-05T09:00:00Z'),
      win('Promised', 4, '2027-01-07T11:00:00Z', true),
      win('Alpha', 4, '2027-01-08T11:00:00+00:00'),
      win('Q1 win', 1, '2027-01-06T11:00:00Z'),
      win('Due later', 2, '2027-01-04T11:00:00Z'),
      win('Q2 win', 2, '2027-01-05T11:00:00Z'),
    ];
    expect(orderWins(wins).map((w) => w.title)).toEqual(['Q1 win', 'Q2 win', 'Q2 project', 'Due later', 'Promised', 'Alpha', 'Zeta']);
  });
});

describe('headline (weeklyHeadline in send-reminders)', () => {
  const figures = { weekStart: '2027-01-04', completed: 23, planned: { planned: 9, done: 6, hit: 4, missed: 1, rest: 0, freeze: 0, off: 0, unplanned: 0 }, slippedTotal: 6 };

  it('done, the plan and slipped tasks; parts without data are left out', () => {
    expect(headline(figures)).toBe('Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped');
    expect(headline({ ...figures, planned: { ...figures.planned, hit: 0, missed: 0 } })).toBe('Week of 4 Jan: 23 done · 6 slipped');
    expect(headline({ ...figures, slippedTotal: 0 })).toBe('Week of 4 Jan: 23 done · plan hit 4/5 days');
    expect(headline({ ...figures, completed: 0, planned: { ...figures.planned, hit: 0, missed: 0 }, slippedTotal: 0 })).toBe('Week of 4 Jan: 0 done');
  });

  it('asOfLabel: the summary moment in the owner zone', () => {
    expect(asOfLabel('2027-01-10T17:00:00Z', 'Europe/Warsaw')).toBe('Sun 18:00');
  });
});

describe('reviewBanner', () => {
  const now = new Date('2027-01-11T08:00:00Z'); // Monday after the Sunday summary of 4 Jan

  it('announces the shown week once summarised and until finished', () => {
    const summarised = review('2027-01-04', { summarisedAt: '2027-01-10T17:00:00Z' });
    expect(reviewBanner(now, SUNDAY_18, [summarised])).toBe(summarised);
    expect(reviewBanner(now, SUNDAY_18, [{ ...summarised, finishedAt: '2027-01-11T07:00:00Z' }])).toBeNull();
  });

  it('nothing before the summary, and not last week once the next one is made', () => {
    expect(reviewBanner(new Date('2027-01-10T16:00:00Z'), SUNDAY_18, [review('2027-01-04', { openedAt: '2027-01-10T15:00:00Z' })])).toBeNull();
    const older = review('2026-12-28', { summarisedAt: '2027-01-03T17:00:00Z' });
    const newer = review('2027-01-04', { summarisedAt: '2027-01-10T17:00:00Z', finishedAt: '2027-01-10T19:00:00Z' });
    expect(reviewBanner(now, SUNDAY_18, [older, newer])).toBeNull();
  });
});

describe('reviewedCount', () => {
  it('counts finished weeks among the newest summarised ones, only since the first', () => {
    const weeks = ['2026-12-28', '2027-01-04', '2027-01-11'].map((w, i) =>
      review(w, { summarisedAt: `${w}T10:00:00Z`, finishedAt: i === 1 ? null : `${w}T11:00:00Z` }),
    );
    expect(reviewedCount([...weeks, review('2027-01-18', { openedAt: '2027-01-18T10:00:00Z' })])).toEqual({ reviewed: 2, of: 3 });
    expect(reviewedCount(weeks, 2)).toEqual({ reviewed: 1, of: 2 });
    expect(reviewedLine({ reviewed: 1, of: 1 })).toBe('Reviews: 1 of the last 1 week');
    expect(reviewedLine({ reviewed: 5, of: 8 })).toBe('Reviews: 5 of the last 8 weeks');
    expect(reviewedLine({ reviewed: 0, of: 0 })).toBeNull();
  });
});
