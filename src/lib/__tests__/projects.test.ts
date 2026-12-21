import { buildDayPlan } from '@/lib/day-plan';
import type { GroupForecast } from '@/lib/forecast';
import {
  countLine, type Goal, goalChoices, goalEntity, type HealthLabel, isActive, linkableTasks, type Project, projectChoices,
  projectEntity, projectHealth, projectHealthLookup, projectOf, projectSections, projectsInTrouble, projectTasks, tasksByProject, troubleHeadline,
} from '@/lib/projects';
import type { Change } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

const NOW = new Date(2026, 11, 21, 10, 0);

const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1', name: 'Move', goalId: null, deadlineOn: null, startedAt: '2026-12-01T09:00:00.000Z', lastCompletedAt: null,
  completedAt: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
});
const byId = <T extends { id: string }>(...rows: T[]) => new Map(rows.map((r) => [r.id, r]));
const task = (id: string, over: Partial<Task> = {}) => ({ id, parentId: null, projectId: null, deletedAt: null, ...over }) as Task;

describe('projectOf', () => {
  const p1 = project();
  const p2 = project({ id: 'p2' });
  const of = (t: Task, tasks: Task[] = [], projects = [p1, p2]) => projectOf(t, byId(t, ...tasks), byId(...projects))?.id ?? null;

  it('finds the task\'s project; an unknown or deleted one is none, a completed one still counts', () => {
    expect(of(task('t', { projectId: 'p1' }))).toBe('p1');
    expect(of(task('t'))).toBeNull();
    expect(of(task('t', { projectId: 'gone' }))).toBeNull();
    expect(of(task('t', { projectId: 'p1' }), [], [project({ deletedAt: NOW.toISOString() })])).toBeNull();
    expect(of(task('t', { projectId: 'p1' }), [], [project({ completedAt: NOW.toISOString() })])).toBe('p1');
  });

  it('a subtask follows its parent, whatever project it names itself', () => {
    const sub = task('s', { parentId: 't', projectId: 'p2' });
    expect(of(sub, [task('t', { projectId: 'p1' })])).toBe('p1');
    expect(of(sub, [task('t')])).toBeNull();
    // Shown on its own once the parent is deleted or missing: its own project counts.
    expect(of(sub, [task('t', { projectId: 'p1', deletedAt: NOW.toISOString() })])).toBe('p2');
    expect(of(sub)).toBe('p2');
  });
});

describe('projectEntity and goalEntity', () => {
  it('reads a server row', () => {
    expect(projectEntity.fromRow({
      id: 'p1', name: 'Move', goal_id: 'g1', deadline_on: '2027-01-29', started_at: '2026-12-01T09:00:00Z',
      last_completed_at: '2026-12-20T09:00:00Z', completed_at: null, deleted_at: null, field_edited_at: null, field_source: null,
    })).toEqual(project({ goalId: 'g1', deadlineOn: '2027-01-29', startedAt: '2026-12-01T09:00:00Z', lastCompletedAt: '2026-12-20T09:00:00Z' }));
  });

  it('never sends the last completion, which the server keeps', () => {
    expect(projectEntity.fieldToKey).not.toHaveProperty('last_completed_at');
  });

  it('refuses the AI', () => {
    const change = (source: 'owner' | 'ai', entity: 'project' | 'goal'): Change => ({
      id: 'c', entity, row_id: 'x', edited_at: NOW.toISOString(), source, fields: { name: 'X' },
    });
    const goal = { id: 'g1', name: 'Office', targetOn: null, completedAt: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {} };
    expect(projectEntity.mayApply?.(project(), 'name', change('ai', 'project'), {})).toBe(false);
    expect(projectEntity.mayApply?.(project(), 'name', change('owner', 'project'), {})).toBe(true);
    expect(goalEntity.mayApply?.(goal, 'name', change('ai', 'goal'), {})).toBe(false);
    expect(goalEntity.mayApply?.(goal, 'name', change('owner', 'goal'), {})).toBe(true);
  });

  it('keeps completed projects, and deleted ones for 7 days', () => {
    expect(projectEntity.keep(project({ completedAt: '2026-01-01T09:00:00Z' }), NOW)).toBe(true);
    expect(projectEntity.keep(project({ deletedAt: new Date(2026, 11, 15, 10).toISOString() }), NOW)).toBe(true);
    expect(projectEntity.keep(project({ deletedAt: new Date(2026, 11, 13, 10).toISOString() }), NOW)).toBe(false);
  });

  it('is active until completed or deleted', () => {
    expect(isActive(project())).toBe(true);
    expect(isActive(project({ completedAt: NOW.toISOString() }))).toBe(false);
    expect(isActive(project({ deletedAt: NOW.toISOString() }))).toBe(false);
  });
});

describe('projectHealth', () => {
  const SETTINGS = { workDays: [1, 2, 3, 4, 5] };
  const FRI_30 = '2026-01-30';
  const iso = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour).toISOString();
  let seq = 0;
  const open = (over: Partial<Task> = {}) =>
    task(`o${(seq += 1)}`, { projectId: 'p1', completedAt: null, waitingFor: null, capturedAt: iso(1, 1), ...over });
  const anna = (over: Partial<Task> = {}) => open({ waitingFor: 'Anna', ...over });

  type Case = { on: [month: number, day: number]; tasks?: Task[]; finish?: GroupForecast } & Partial<Project>;
  function health({ on: [month, day], tasks = [open()], finish = { early: '2026-01-28', late: '2026-01-28' }, ...over }: Case) {
    const asked = jest.fn(() => finish);
    const row = project({ startedAt: iso(month, day), ...over });
    return { ...projectHealth(row, tasks, asked, new Date(2026, month - 1, day, 9), SETTINGS), asked: asked.mock.calls.length };
  }

  it('is null once completed or deleted', () => {
    for (const over of [{ completedAt: iso(1, 5) }, { deletedAt: iso(1, 5) }]) {
      expect(projectHealth(project(over), [], () => ({ early: null, late: null }), NOW, SETTINGS)).toBeNull();
    }
  });

  describe('stalled', () => {
    it('counts 14 days from creation, and again from reopening', () => {
      const startedAt = iso(3, 1, 23);
      expect(health({ on: [3, 14], startedAt })).toMatchObject({ label: 'on-track', idleDays: 13, reason: '1 open task' });
      expect(health({ on: [3, 15], startedAt })).toMatchObject({ label: 'stalled', idleDays: 14, reason: 'Nothing done for 14 days' });
      expect(health({ on: [3, 15], startedAt: iso(3, 10) }).label).toBe('on-track');
    });

    it('counts from the last completion the server knows, or a newer one on the device', () => {
      const startedAt = iso(1, 1);
      expect(health({ on: [3, 15], startedAt, lastCompletedAt: iso(3, 2) }).idleDays).toBe(13);
      const done = open({ completedAt: iso(3, 14) });
      expect(health({ on: [3, 15], startedAt, lastCompletedAt: iso(3, 1), tasks: [open(), done] })).toMatchObject({ label: 'on-track', idleDays: 1 });
    });

    it('with no open tasks says so, before and after 14 days', () => {
      const startedAt = iso(1, 1);
      expect(health({ on: [3, 15], startedAt, lastCompletedAt: iso(3, 14), tasks: [], deadlineOn: '2026-03-10' }))
        .toMatchObject({ label: 'on-track', openCount: 0, reason: 'No open tasks', asked: 0 });
      expect(health({ on: [3, 21], startedAt, lastCompletedAt: iso(3, 1), tasks: [] }))
        .toMatchObject({ label: 'stalled', reason: 'No open tasks · nothing done for 20 days' });
    });
  });

  describe('with a deadline on Friday 30 January', () => {
    const at = (over: Partial<Case>) => health({ on: [1, 20], deadlineOn: FRI_30, ...over });

    it('is tight when only the bad case misses it, at risk when the good case does', () => {
      expect(at({})).toMatchObject({ label: 'on-track', tight: false, reason: 'Finishes Wed 28 Jan, deadline Fri 30 Jan' });
      expect(at({ finish: { early: '2026-01-28', late: '2026-02-03' } }))
        .toMatchObject({ label: 'on-track', tight: true, reason: 'Tight: could finish Tue 3 Feb, deadline Fri 30 Jan' });
      expect(at({ finish: { early: '2026-01-28', late: null } }))
        .toMatchObject({ label: 'on-track', tight: true, reason: 'Tight: could take more than 8 weeks, deadline Fri 30 Jan' });
      expect(at({ finish: { early: '2026-02-02', late: '2026-02-05' } }))
        .toMatchObject({ label: 'at-risk', tight: false, reason: 'Finishes Mon 2 Feb, deadline Fri 30 Jan' });
      expect(at({ finish: { early: null, late: null } }))
        .toMatchObject({ label: 'at-risk', reason: 'More than 8 weeks of work, deadline Fri 30 Jan' });
    });

    it('is on time when done on the deadline day itself', () => {
      expect(at({ finish: { early: FRI_30, late: FRI_30 } })).toMatchObject({ label: 'on-track', tight: false });
      expect(at({ on: [1, 30], finish: { early: FRI_30, late: FRI_30 } }).label).toBe('on-track');
    });

    it('is at risk once the deadline has passed, without a forecast', () => {
      expect(at({ on: [1, 31] })).toMatchObject({ label: 'at-risk', reason: 'Deadline Fri 30 Jan has passed', asked: 0 });
    });

    it('is at risk rather than stalled when both hold, and names the idle days', () => {
      const idle = { startedAt: new Date(2025, 11, 31, 12).toISOString() };
      expect(at({ ...idle, finish: { early: '2026-02-04', late: '2026-02-04' } }))
        .toMatchObject({ label: 'at-risk', idleDays: 20, reason: 'Finishes Wed 4 Feb, deadline Fri 30 Jan · nothing done for 20 days' });
      expect(at(idle)).toMatchObject({ label: 'stalled', reason: 'Nothing done for 20 days' });
    });

    it('waiting work puts it at risk from the last work day before', () => {
      expect(at({ on: [1, 28], tasks: [anna()] }))
        .toMatchObject({ label: 'on-track', reason: 'Deadline Fri 30 Jan · 1 task waits on Anna', asked: 0 });
      expect(at({ on: [1, 29], tasks: [anna()] })).toMatchObject({ label: 'at-risk', reason: 'Waits on Anna, deadline Fri 30 Jan' });
      const monday = { deadlineOn: '2026-02-02', tasks: [anna()] };
      expect(at({ ...monday, on: [1, 29] }).label).toBe('on-track');
      expect(at({ ...monday, on: [1, 30] }).label).toBe('at-risk');
    });

    it('names who the waiting tasks wait on', () => {
      const tasks = [open(), anna(), anna({ waitingFor: 'anna' }), anna({ waitingFor: 'Tom', capturedAt: iso(1, 2) })];
      expect(at({ tasks: tasks.slice(0, 3) })).toMatchObject({
        waitingOn: 'Anna', reason: 'Finishes Wed 28 Jan, deadline Fri 30 Jan · 2 tasks wait on Anna',
      });
      expect(at({ tasks }).waitingOn).toBe('Anna and 1 other');
    });
  });

  it("can't check a deadline past 8 weeks when the work is too: on track", () => {
    const none = { early: null, late: null };
    expect(health({ on: [1, 5], deadlineOn: '2026-06-05', finish: none })).toMatchObject({ label: 'on-track', reason: 'Too far ahead to check' });
    // The last day of the forecast is 55 days ahead.
    expect(health({ on: [1, 5], deadlineOn: '2026-03-01', finish: none }).label).toBe('at-risk');
    expect(health({ on: [1, 5], deadlineOn: '2026-03-02', finish: none }).label).toBe('on-track');
  });

  it('forecasts the work that waits on nobody, a parent covering its subtasks', () => {
    const parent = open();
    const done = open({ completedAt: iso(1, 19) });
    const stuck = anna();
    const tasks = [
      parent, open({ id: 'sub', parentId: parent.id }), done, open({ id: 'left', parentId: done.id }),
      stuck, open({ id: 'mine', parentId: stuck.id }),
    ];
    const finish = jest.fn((_: Task[]): GroupForecast => ({ early: '2026-01-28', late: '2026-01-28' }));
    const result = projectHealth(project({ deadlineOn: FRI_30, startedAt: iso(1, 19) }), tasks, finish, new Date(2026, 0, 20, 9), SETTINGS);
    expect(finish.mock.calls[0][0].map((t) => t.id)).toEqual([parent.id, 'left', 'mine']);
    expect(result?.openCount).toBe(3); // the parent, the waiting task, the subtask left of a done one
  });
});

describe('projectHealthLookup', () => {
  const settings = { workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00', workDays: [1, 2, 3, 4, 5] };
  const work = (id: string, over: Partial<Task> = {}) => task(id, {
    title: id, dueDate: null, dueTime: null, important: true, urgent: false, startDate: null, startTime: null, durationMinutes: 540,
    completedAt: null, waitingFor: null, capturedAt: '2026-12-14T09:00:00.000Z', ...over,
  });
  function lookup(tasks: Task[], projects: Project[]) {
    const input = jest.fn(() => ({
      tasks, settings, now: NOW, meetings: [], dayPlans: [], timeEntries: [],
      today: buildDayPlan({ tasks, meetings: [], settings, plan: null, now: NOW }),
    }));
    return { health: projectHealthLookup({ tasks, projects, now: NOW, settings }, input), input };
  }
  const recent = { startedAt: '2026-12-20T09:00:00.000Z' };

  it('a completed subtask counts as activity in its parent\'s project', () => {
    const tasks = [work('t', { projectId: 'p1' }), work('s', { parentId: 't', completedAt: '2026-12-20T09:00:00.000Z' })];
    expect(tasksByProject(tasks, [project()]).get('p1')).toHaveLength(2);
    expect(lookup(tasks, [project()]).health(project())).toMatchObject({ label: 'on-track', idleDays: 1, openCount: 1 });
  });

  it('two projects with undated work share the free time, the one due sooner first', () => {
    // Monday 21 December 10:00, so 7 free hours today and 9 a day after; each project needs 18.
    const soon = project({ ...recent, deadlineOn: '2026-12-24' });
    const later = project({ ...recent, id: 'p2', deadlineOn: '2026-12-25' });
    const tasks = ['a', 'b'].flatMap((n) => [work(`p1${n}`, { projectId: 'p1' }), work(`p2${n}`, { projectId: 'p2' })]);
    const both = lookup(tasks, [soon, later]);
    expect(both.health(soon)?.reason).toBe('Finishes Wed 23 Dec, deadline Thu 24 Dec');
    expect(both.health(later)?.reason).toBe('Tight: could finish Wed 30 Dec, deadline Fri 25 Dec');
    // On its own, the later one would be done as early as the other.
    const alone = lookup(tasks.filter((t) => t.projectId === 'p2'), [later]);
    expect(alone.health(later)?.reason).toBe('Finishes Wed 23 Dec, deadline Fri 25 Dec');
  });

  it('prepares the forecast once, and only for a project with a deadline', () => {
    const plain = project(recent);
    const due = project({ ...recent, id: 'p2', deadlineOn: '2027-01-29' });
    const { health, input } = lookup([work('a', { projectId: 'p1' }), work('b', { projectId: 'p2' })], [plain, due]);
    health(plain);
    expect(input).not.toHaveBeenCalled();
    expect(health(due)).toBe(health(due));
    expect(input).toHaveBeenCalledTimes(1);
  });
});

describe('screens', () => {
  const at = (day: number) => new Date(2026, 11, day, 9).toISOString();
  const row = (id: string, over: Partial<Task> = {}) =>
    task(id, { title: id, dueDate: null, dueTime: null, important: null, urgent: null, completedAt: null, waitingFor: null, capturedAt: at(1), ...over });
  const goal = (id: string, over: Partial<Goal> = {}): Goal => ({
    id, name: id, targetOn: null, completedAt: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {}, ...over,
  });
  /** Labels by project id; the rest is not looked at. */
  const healthOf = (labels: Record<string, HealthLabel>) => (p: Project) =>
    ({ label: labels[p.id] ?? 'on-track', tight: false, idleDays: 0, openCount: 1, waitingOn: null, reason: '' }) as const;

  it('lists subtasks on their own only once their parent is completed', () => {
    const tasks = [
      row('open', { projectId: 'p1' }), row('under-open', { parentId: 'open' }), row('done-under-open', { parentId: 'open', completedAt: at(20) }),
      row('done', { projectId: 'p1', completedAt: at(20) }), row('left', { parentId: 'done' }),
      row('long-done', { projectId: 'p1', completedAt: at(10) }), row('elsewhere', { projectId: 'p2' }),
    ];
    const shown = projectTasks(tasks, [project(), project({ id: 'p2' })], 'p1', NOW);
    expect(shown.open.map((t) => t.id).sort()).toEqual(['left', 'open']);
    expect(shown.completed.map((t) => t.id)).toEqual(['done']);
  });

  it('offers open top-level tasks that are not here yet, found without accents', () => {
    const tasks = [
      row('a', { title: 'Zażółć gęślą' }), row('b', { title: 'Call Tom', projectId: 'p2' }), row('here', { projectId: 'p1' }),
      row('sub', { parentId: 'a' }), row('finished', { completedAt: at(20) }), row('gone', { deletedAt: at(20) }),
    ];
    const offered = (filter: string) =>
      linkableTasks(tasks, [project(), project({ id: 'p2', name: 'Other' })], 'p1', filter, NOW).map((o) => [o.task.id, o.project?.name ?? null]);
    expect(offered('').sort()).toEqual([['a', null], ['b', 'Other']]);
    expect(offered(' zazolc GES')).toEqual([['a', null]]);
    expect(offered('nothing')).toEqual([]);
  });

  it('groups active projects by goal: by target date, no goal last; worst health first', () => {
    const goals = [goal('late', { targetOn: '2027-06-30' }), goal('none'), goal('soon', { targetOn: '2027-01-30' }), goal('gone', { deletedAt: at(1) })];
    const p = (id: string, over: Partial<Project> = {}) => project({ id, name: id, ...over });
    const projects = [
      p('fine', { goalId: 'late', deadlineOn: '2027-01-01' }), p('fine-undated', { goalId: 'late' }), p('stuck', { goalId: 'late' }),
      p('risky', { goalId: 'late' }), p('loose', { goalId: 'gone' }), p('unknown', { goalId: 'x' }),
    ];
    const health = healthOf({ stuck: 'stalled', risky: 'at-risk' });
    const { sections } = projectSections(projects, goals, health);
    expect(sections.map((s) => [s.goal?.id ?? null, s.projects.map((x) => x.id)])).toEqual([
      ['soon', []], ['late', ['risky', 'stuck', 'fine', 'fine-undated']], ['none', []], [null, ['loose', 'unknown']],
    ]);
    expect(countLine(sections[1].projects, health)).toBe('4 projects · 1 at risk · 1 stalled');
    expect(countLine([projects[0]], health)).toBe('1 project');
    expect(countLine([], health)).toBe('No active projects');
  });

  it('a completed goal still heads its active projects; other completed rows are listed apart', () => {
    const goals = [goal('busy', { completedAt: at(2) }), goal('old', { completedAt: at(1) })];
    const projects = [
      project({ id: 'a', goalId: 'busy' }), project({ id: 'b', goalId: 'old', completedAt: at(3) }), project({ id: 'c', completedAt: at(4) }),
    ];
    const result = projectSections(projects, goals, healthOf({}));
    expect(result.sections.map((s) => s.goal?.id)).toEqual(['busy']);
    expect(result.completedGoals.map((g) => g.id)).toEqual(['old']);
    expect(result.completedProjects.map((x) => x.id)).toEqual(['c', 'b']);
  });

  it('Today lists at-risk projects by deadline, then stalled ones by idle days; ties by name', () => {
    const p = (id: string, over: Partial<Project> = {}) => project({ id, name: id, ...over });
    const labels = healthOf({ late: 'at-risk', b: 'at-risk', a: 'at-risk', idle: 'stalled', idler: 'stalled', twin: 'stalled', done: 'at-risk', gone: 'stalled' });
    const idle: Record<string, number> = { idle: 15, idler: 40, twin: 15 };
    const health = (x: Project) => ({ ...labels(x), idleDays: idle[x.id] ?? 0, tight: x.id === 'tight' });
    const rows = projectsInTrouble(
      [
        p('twin', { deadlineOn: '2026-12-22' }), p('idle'), p('idler'), p('fine'), p('tight', { deadlineOn: '2026-12-22' }),
        p('late', { deadlineOn: '2027-02-01' }), p('b', { deadlineOn: '2027-01-10' }), p('a', { deadlineOn: '2027-01-10' }),
        p('done', { completedAt: at(1) }), p('gone', { deletedAt: at(1) }),
      ],
      health,
    );
    expect(rows.map((r) => r.project.id)).toEqual(['a', 'b', 'late', 'idler', 'idle', 'twin']);
    expect(troubleHeadline(rows)).toBe('6 projects: 3 at risk, 3 stalled');
    expect(troubleHeadline(rows.slice(0, 1))).toBe('1 project at risk');
    expect(troubleHeadline(rows.slice(0, 2))).toBe('2 projects at risk');
    expect(troubleHeadline(rows.slice(3, 4))).toBe('1 project stalled');
    expect(troubleHeadline(rows.slice(3, 5))).toBe('2 projects stalled');
    expect(projectsInTrouble([p('fine')], health)).toEqual([]);
  });

  it('offers active projects and goals, plus the current one when completed', () => {
    const projects = [project({ id: 'b', name: 'b' }), project({ id: 'a', name: 'A' }), project({ id: 'done', name: 'done', completedAt: at(1) })];
    expect(projectChoices(projects, null).map((x) => x.id)).toEqual(['a', 'b']);
    expect(projectChoices(projects, 'done').map((x) => x.id)).toEqual(['a', 'b', 'done']);
    const goals = [goal('done', { completedAt: at(1) }), goal('gone', { deletedAt: at(1) }), goal('x')];
    expect(goalChoices(goals, 'done').map((g) => g.id)).toEqual(['done', 'x']);
    expect(goalChoices(goals, 'gone').map((g) => g.id)).toEqual(['x']);
  });
});
