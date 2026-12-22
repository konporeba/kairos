// The breakdown editor's proposal (S-21 phase 4, FR-009): Claude's steps for a task, or the
// owner's own when the AI had none, edited before saving with public.save_breakdown. Only the
// first step is dated (with the task's due date), so Today shows a small first step instead of
// the big task; the owner can change or clear that date. Pure: the editor holds the state.
import { randomUuid } from '@/lib/uuid';

/** Most steps one save takes (the server's limit). */
export const MAX_SAVED_STEPS = 10;

export type Step = { key: string; title: string; dueDate: string | null };

/** `model` is the AI's when the steps came from it (logged as an AI batch); null = the owner's. */
export type Proposal = { model: string | null; steps: Step[] };

const step = (title: string, dueDate: string | null = null): Step => ({ key: randomUuid(), title, dueDate });

/**
 * A proposal from the AI's steps: the first one due on the task's due date, the rest undated.
 * No steps (the AI had none, or failed) is the owner's own empty proposal with one blank row.
 */
export function fromAi(ai: { model: string; steps: { title: string }[] } | null, taskDue: string | null): Proposal {
  const titles = (ai?.steps ?? []).map((s) => s.title.trim()).filter((t) => t !== '');
  if (!ai || titles.length === 0) return { model: null, steps: [step('', taskDue)] };
  return { model: ai.model, steps: titles.map((t, i) => step(t, i === 0 ? taskDue : null)) };
}

export function rename(p: Proposal, key: string, title: string): Proposal {
  return { ...p, steps: p.steps.map((s) => (s.key === key ? { ...s, title } : s)) };
}

export function setDate(p: Proposal, key: string, dueDate: string | null): Proposal {
  return { ...p, steps: p.steps.map((s) => (s.key === key ? { ...s, dueDate } : s)) };
}

export function removeStep(p: Proposal, key: string): Proposal {
  return { ...p, steps: p.steps.filter((s) => s.key !== key) };
}

/** A blank step at the end (none past the save limit). */
export function addStep(p: Proposal): Proposal {
  return p.steps.length >= MAX_SAVED_STEPS ? p : { ...p, steps: [...p.steps, step('')] };
}

/** A step one place up (-1) or down (+1); the dates stay with their steps. */
export function moveStep(p: Proposal, key: string, by: -1 | 1): Proposal {
  const i = p.steps.findIndex((s) => s.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= p.steps.length) return p;
  const steps = [...p.steps];
  [steps[i], steps[j]] = [steps[j], steps[i]];
  return { ...p, steps };
}

/** What is sent: blank titles dropped, whitespace collapsed. Empty = nothing to save. */
export function toSave(p: Proposal): { title: string; dueDate: string | null }[] {
  return p.steps
    .map((s) => ({ title: s.title.replace(/\s+/g, ' ').trim(), dueDate: s.dueDate }))
    .filter((s) => s.title !== '')
    .slice(0, MAX_SAVED_STEPS);
}
