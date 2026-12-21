import { goalEntity, isActive, type Project, projectEntity, projectOf } from '@/lib/projects';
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
