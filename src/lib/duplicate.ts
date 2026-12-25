// "Duplicate" on a task (TickTick's): a new task with the same title, notes, dates, list, tags,
// priority, reminders, repeat and checklist, and copies of its open subtasks. Saved as the owner's
// own capture, so it is not the same series as a repeating original.

import type { Task } from '@/lib/tasks';

export type CopyRow = { entity: 'task'; id: string; fields: Record<string, unknown> };

function copyFields(task: Task, newId: () => string): Record<string, unknown> {
  const fields: Record<string, unknown> = { title: task.title, raw_input: task.title };
  const set = (field: string, value: unknown) => {
    if (value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0) && value !== '') fields[field] = value;
  };
  set('notes', task.notes);
  set('due_date', task.dueDate);
  set('due_time', task.dueTime);
  set('start_date', task.startDate);
  set('start_time', task.startTime);
  set('duration_minutes', task.durationMinutes);
  set('list_id', task.listId);
  set('tag_ids', task.tagIds);
  set('important', task.important);
  set('urgent', task.urgent);
  set('keywords', task.keywords);
  set('project_id', task.projectId);
  if (task.dueDate) {
    set('reminders', task.reminders);
    set('repeat_rule', task.repeatRule);
    if (task.repeatRule) set('repeat_from', task.repeatFrom);
  }
  set('waiting_for', task.waitingFor);
  set('follow_up_on', task.followUpOn);
  set('checklist', task.checklist.map((item) => ({ id: newId(), text: item.text, done: item.done })));
  return fields;
}

/** The rows that make the copy: the task first, then its open subtasks under it. */
export function duplicateRows(task: Task, tasks: readonly Task[], newId: () => string): CopyRow[] {
  const id = newId();
  const rows: CopyRow[] = [{ entity: 'task', id, fields: copyFields(task, newId) }];
  for (const child of tasks) {
    if (child.parentId !== task.id || child.deletedAt || child.completedAt) continue;
    rows.push({ entity: 'task', id: newId(), fields: { ...copyFields(child, newId), parent_id: id } });
  }
  return rows;
}
