// Research on the task screen (S-28 + S-29): which run is current, which is earlier, what the
// owner picked, and how each is labelled. Pure; the panel is src/components/task-research.tsx.
import type { NearbyOption, ProductOption, ResearchKind, ResearchRun } from '@/lib/ai-api';
import type { Task } from '@/lib/tasks';

/**
 * The AI suggests research on this task (S-28): it set a hint, and the owner has neither dismissed
 * it nor started research from it (starting stamps the dismissal too, so rows, which cannot see
 * runs, drop the marker), and the task is open.
 */
export function researchSuggested(task: Pick<Task, 'researchHint' | 'researchDismissedAt' | 'completedAt'>): ResearchKind | null {
  if (task.researchDismissedAt != null || task.completedAt != null) return null;
  return task.researchHint ?? null;
}

/** The newest run (current) and the newest done run before it (earlier results). Runs come newest first. */
export function currentAndEarlier(runs: readonly ResearchRun[]): { current: ResearchRun | null; earlier: ResearchRun | null } {
  const current = runs[0] ?? null;
  const earlier = runs.find((r) => r !== current && r.status === 'done' && r.result !== null) ?? null;
  return { current, earlier };
}

/** Whether a run is still being researched. */
export function isActive(run: ResearchRun | null | undefined): boolean {
  return run?.status === 'queued' || run?.status === 'running';
}

/**
 * How long a run may stay active before the screen stops asking for news (review F4): one sweep
 * interval (5 min) plus the job's deadline, rounded up. A run still active after that is stuck.
 */
export const STALL_MS = 6 * 60_000;

/** When a run counts as stalled (ms since the epoch); null for a run that isn't active. */
export function stallsAt(run: ResearchRun | null | undefined): number | null {
  if (!run || !isActive(run)) return null;
  const started = Date.parse(run.createdAt);
  return Number.isFinite(started) ? started + STALL_MS : null;
}

/** Whether an active run has gone on far longer than research takes. */
export function isStalled(run: ResearchRun | null | undefined, now: Date): boolean {
  const at = stallsAt(run);
  return at !== null && now.getTime() >= at;
}

export type PickedOption = { run: ResearchRun; option: NearbyOption | ProductOption };

/** The option the owner picked, with its run; null when none (or it can no longer be read). */
export function chosenOption(runs: readonly ResearchRun[]): PickedOption | null {
  for (const run of runs) {
    if (run.chosenIndex === null || !run.result || !('options' in run.result)) continue;
    const options: (NearbyOption | ProductOption)[] = run.result.options;
    const option = options.find((o) => o.index === run.chosenIndex);
    if (option) return { run, option };
  }
  return null;
}

/** "179 PLN", "129.99 PLN"; the number alone without a currency. */
export function priceLabel(price: number, currency: string): string {
  const amount = Number.isInteger(price) ? String(price) : price.toFixed(2);
  return currency ? `${amount} ${currency}` : amount;
}

export function isProduct(option: NearbyOption | ProductOption): option is ProductOption {
  return 'shop' in option;
}

/** What the pinned line shows after the name: the price and shop, or how to reach the place. */
export function pickedDetail(option: NearbyOption | ProductOption): string | null {
  if (isProduct(option)) return `${priceLabel(option.price, option.currency)} at ${option.shop}`;
  return option.phone ?? option.address ?? null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** "today 10:42", "yesterday 18:05" or "3 Jan 09:15", in the device's time. */
export function whenLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === dayKey(now)) return `today ${time}`;
  if (dayKey(at) === dayKey(yesterday)) return `yesterday ${time}`;
  const year = at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`;
  return `${at.getDate()} ${MONTHS[at.getMonth()]}${year} ${time}`;
}

/** "Researched today 10:42" (when it finished, else when it started). */
export function researchedLabel(run: ResearchRun, now: Date): string {
  return `Researched ${whenLabel(run.finishedAt ?? run.createdAt, now)}`;
}

const KIND_LABELS: Record<ResearchKind, string> = { nearby: 'Nearby', products: 'Products', topic: 'Topic' };

export function kindLabel(kind: ResearchKind): string {
  return KIND_LABELS[kind];
}

/** What a failed run says, with the server's reason when it gave one. */
export function failureMessage(run: ResearchRun): string {
  const reason = run.error?.trim() || (run.status === 'done' ? "The results couldn't be read." : null);
  return reason ? `Couldn't finish research. ${reason}` : "Couldn't finish research.";
}

/** Whether a finished run counts as failed for the panel: failed, or done with nothing readable. */
export function hasFailed(run: ResearchRun): boolean {
  return run.status === 'failed' || (run.status === 'done' && run.result === null);
}

/** "4.8 ★ (164 reviews) · 2.5 km": the facts a place card leads with; empty when none were found. */
export function placeFacts(option: NearbyOption): string {
  const parts: string[] = [];
  if (option.rating !== undefined) {
    parts.push(option.reviews !== undefined ? `${option.rating} ★ (${option.reviews} review${option.reviews === 1 ? '' : 's'})` : `${option.rating} ★`);
  }
  if (option.distanceKm !== undefined) parts.push(`${option.distanceKm} km`);
  return parts.join(' · ');
}
