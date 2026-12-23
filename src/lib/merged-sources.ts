// "Also from" on a kept task (S-16): the tasks merged into it, named by where they came from: the
// meeting (its label), a photo, or else their own title. The device keeps merged tasks for this.
import { type MeetingNote, noteLabel } from '@/lib/meeting-notes';
import type { Task } from '@/lib/tasks';

export function mergedSources(
  task: Pick<Task, 'id'>,
  tasks: Pick<Task, 'id' | 'title' | 'mergedInto' | 'deletedAt' | 'meetingNoteId' | 'captureKind' | 'capturedAt'>[],
  meetingNotes: Pick<MeetingNote, 'id' | 'title' | 'startedAt'>[],
  now: Date,
): string[] {
  return tasks
    .filter((t) => t.mergedInto === task.id && t.deletedAt !== null)
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt) || (a.id < b.id ? -1 : 1))
    .map((t) => {
      if (t.meetingNoteId) {
        const note = meetingNotes.find((n) => n.id === t.meetingNoteId);
        return note ? noteLabel(note, now) : 'a meeting';
      }
      if (t.captureKind === 'photo') return 'a photo';
      return `“${t.title}”`;
    });
}
