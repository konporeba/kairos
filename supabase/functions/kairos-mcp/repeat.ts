// The next copy of a repeating task an AI tool completes (S-18), built as the device builds it
// (src/lib/sync-engine.ts nextCopy) with the same recurrence rules (../_shared/recurrence.ts, a
// byte-identical copy of src/lib/recurrence.ts). Only the task itself: when the copy is saved, the
// server copies the live subtasks (sync.copy_missing_subtasks). A waiting copy gets the server's
// default follow-up (sync.default_follow_up).
import { keepGap, nextDue, parseRepeat, type RepeatFrom } from '../_shared/recurrence.ts';

/** The task columns a copy reads. */
export type RepeatSource = {
  id: string;
  title: string;
  raw_input: string;
  /** The owner's notes (S-15); '' or missing when none. */
  notes?: string | null;
  due_date: string | null;
  due_time: string | null;
  start_date: string | null;
  start_time: string | null;
  repeat_rule: string | null;
  repeat_from: RepeatFrom;
  parent_id: string | null;
  project_id: string | null;
  checklist: { text: string; done: boolean }[] | null;
  reminders: unknown[] | null;
  waiting_for: string | null;
  list_id: string | null;
  tag_ids: string[] | null;
  keywords: string[] | null;
  important: boolean | null;
  urgent: boolean | null;
  duration_minutes: number | null;
  field_source: Record<string, string> | null;
};

export type RepeatCopy = { task_id: string; fields: Record<string, unknown>; ai_fields: Record<string, unknown> };

/** Fields a copy takes over with the source that set them (the AI's sorting stays the AI's). */
const SORTED_FIELDS = ['list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes'] as const;

/**
 * The copy to save with the completion; `ended` when the series is over (past "Ends on"); null
 * when the task does not repeat (no rule, or no due date).
 */
export function repeatCopy(original: RepeatSource, today: string, newId: string): RepeatCopy | { ended: true } | null {
  const rule = parseRepeat(original.repeat_rule);
  if (!rule || original.due_date === null) return null;
  const due = nextDue(rule, { due: original.due_date, today, completedOn: today, from: original.repeat_from });
  if (due === null) return { ended: true };

  const fields: Record<string, unknown> = {
    title: original.title,
    raw_input: original.raw_input,
    due_date: due,
    repeat_rule: original.repeat_rule,
    repeat_from: original.repeat_from,
  };
  if (original.notes) fields.notes = original.notes;
  if (original.parent_id) fields.parent_id = original.parent_id;
  if (original.project_id) fields.project_id = original.project_id;
  if (original.due_time) fields.due_time = original.due_time;
  if (original.start_date) {
    const start = keepGap(original.start_date, original.due_date, due);
    if (start) {
      fields.start_date = start;
      if (original.start_time) fields.start_time = original.start_time;
    }
  }
  const checklist = original.checklist ?? [];
  if (checklist.length > 0) fields.checklist = checklist.map((item) => ({ ...item, done: false }));
  const reminders = original.reminders ?? [];
  if (reminders.length > 0) fields.reminders = reminders;
  if (original.waiting_for) fields.waiting_for = original.waiting_for;

  const ai_fields: Record<string, unknown> = {};
  for (const field of SORTED_FIELDS) {
    const value = original[field];
    if (value === null || (Array.isArray(value) && value.length === 0)) continue;
    (original.field_source?.[field] === 'ai' ? ai_fields : fields)[field] = value;
  }
  return { task_id: newId, fields, ai_fields };
}
