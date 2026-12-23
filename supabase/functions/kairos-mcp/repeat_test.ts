import assert from 'node:assert/strict';

import { type RepeatSource, repeatCopy } from './repeat.ts';

const base: RepeatSource = {
  id: 'e1000000-0000-4000-8000-000000000002',
  title: 'gym',
  raw_input: 'gym mondays',
  due_date: '2027-01-11',
  due_time: '07:00:00',
  start_date: '2027-01-10',
  start_time: '18:00:00',
  repeat_rule: 'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
  repeat_from: 'due',
  parent_id: null,
  project_id: 'f1000000-0000-4000-8000-000000000001',
  checklist: [{ text: 'shoes', done: true }],
  reminders: [{ offset_minutes: 30 }],
  waiting_for: null,
  list_id: 'a1000000-0000-4000-8000-000000000001',
  tag_ids: ['b1000000-0000-4000-8000-000000000001'],
  keywords: [],
  important: true,
  urgent: null,
  duration_minutes: 60,
  field_source: { list_id: 'ai', tag_ids: 'owner', important: 'ai', duration_minutes: 'owner' },
};

Deno.test('a weekly task gets its next copy as the device builds it', () => {
  const copy = repeatCopy(base, '2027-01-11', 'new-id');
  assert.ok(copy && !('ended' in copy));
  assert.equal(copy.task_id, 'new-id');
  assert.deepEqual(copy.fields, {
    title: 'gym',
    raw_input: 'gym mondays',
    due_date: '2027-01-18',
    repeat_rule: base.repeat_rule,
    repeat_from: 'due',
    project_id: base.project_id,
    due_time: '07:00:00',
    // The start keeps its one-day gap before the due date.
    start_date: '2027-01-17',
    start_time: '18:00:00',
    checklist: [{ text: 'shoes', done: false }],
    reminders: [{ offset_minutes: 30 }],
    tag_ids: base.tag_ids,
    duration_minutes: 60,
  });
  // The AI's sorting stays the AI's; empty values are not copied.
  assert.deepEqual(copy.ai_fields, { list_id: base.list_id, important: true });
});

Deno.test('a task completed late repeats from today, not from its old due date', () => {
  const copy = repeatCopy(base, '2027-01-20', 'id');
  assert.ok(copy && !('ended' in copy));
  assert.equal(copy.fields.due_date, '2027-01-25');
});

Deno.test('"from completion" repeats count from the completion day', () => {
  const copy = repeatCopy({ ...base, repeat_rule: 'DTSTART:20270111\nRRULE:FREQ=DAILY;INTERVAL=3', repeat_from: 'completion' }, '2027-01-12', 'id');
  assert.ok(copy && !('ended' in copy));
  assert.equal(copy.fields.due_date, '2027-01-15');
});

Deno.test('an ended series has no next copy; a task without a rule or due date does not repeat', () => {
  assert.deepEqual(repeatCopy({ ...base, repeat_rule: 'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20270115' }, '2027-01-11', 'id'), {
    ended: true,
  });
  assert.equal(repeatCopy({ ...base, repeat_rule: null }, '2027-01-11', 'id'), null);
  assert.equal(repeatCopy({ ...base, due_date: null }, '2027-01-11', 'id'), null);
});

Deno.test('a waiting task stays waiting on the same person (the server sets the follow-up)', () => {
  const copy = repeatCopy({ ...base, waiting_for: 'Anna' }, '2027-01-11', 'id');
  assert.ok(copy && !('ended' in copy));
  assert.equal(copy.fields.waiting_for, 'Anna');
  assert.equal('follow_up_on' in copy.fields, false);
});

Deno.test('a monthly task keeps its day of the month, and "the last day" fits a short month', () => {
  const on15 = repeatCopy(
    { ...base, due_date: '2027-01-15', start_date: null, start_time: null, repeat_rule: 'DTSTART:20270115\nRRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15' },
    '2027-01-15',
    'id',
  );
  assert.ok(on15 && !('ended' in on15));
  assert.equal(on15.fields.due_date, '2027-02-15');
  const last = repeatCopy(
    { ...base, due_date: '2027-01-31', start_date: null, start_time: null, repeat_rule: 'DTSTART:20270131\nRRULE:FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=-1' },
    '2027-01-31',
    'id',
  );
  assert.ok(last && !('ended' in last));
  assert.equal(last.fields.due_date, '2027-02-28');
});

Deno.test('the next copy carries the notes (S-15); none when there are none', () => {
  const withNotes = repeatCopy({ ...base, notes: 'Bring the blue towel' }, '2027-01-11', 'id');
  assert.ok(withNotes && !('ended' in withNotes));
  assert.equal(withNotes.fields.notes, 'Bring the blue towel');
  const without = repeatCopy({ ...base, notes: '' }, '2027-01-11', 'id');
  assert.ok(without && !('ended' in without));
  assert.equal('notes' in without.fields, false);
});
