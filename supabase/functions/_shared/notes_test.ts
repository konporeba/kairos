import assert from 'node:assert/strict';

import { buildJevRequest } from './jev.ts';
import { NOTES_PROMPT_MAX, notesLines, promptNotes } from './notes.ts';

Deno.test('notes for a prompt: trimmed, none when empty, cut at 2,000 characters', () => {
  assert.equal(promptNotes(null), null);
  assert.equal(promptNotes('  \n '), null);
  assert.equal(promptNotes('  Bring the invoice '), 'Bring the invoice');
  const long = promptNotes('a'.repeat(5000))!;
  assert.equal(long.length, NOTES_PROMPT_MAX + 1);
  assert.ok(long.endsWith('…'));
  assert.deepEqual(notesLines(''), []);
  assert.deepEqual(notesLines('x'), ['Notes:\nx']);
});

Deno.test('the AI sort reads the notes as context', () => {
  const all = { list: true, tags: false, important: true, urgent: true };
  const req = buildJevRequest({ title: 'Call Bob', rawInput: 'Call Bob', dueDate: null, notes: 'About the invoice' }, [], [], '2027-01-11', all)!;
  assert.match(req.body.state, /Notes:\nAbout the invoice/);
  const bare = buildJevRequest({ title: 'Call Bob', rawInput: 'Call Bob', dueDate: null }, [], [], '2027-01-11', all)!;
  assert.doesNotMatch(bare.body.state, /Notes:/);
});
