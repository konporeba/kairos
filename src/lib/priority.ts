// The single priority model (PRD FR-011): an Eisenhower quadrant derived from importance and
// urgency. The owner's own marks always win. Without a mark, a task is important when it is in
// an active project (S-25), and it is urgent when it is open and overdue or due within 2 working days (Mon–Fri, counting today).
// Pure: the planner (S-05) ports the same rule to the server.

export type Quadrant = 1 | 2 | 3 | 4;
export type UrgentReason = 'marked' | 'overdue' | 'due-soon' | null;
export type ImportantReason = 'marked' | 'project' | null;

export type PriorityInput = {
  important: boolean | null;
  urgent: boolean | null;
  dueDate: string | null;
  completedAt: string | null;
  /** Its project is active: important unless marked otherwise. */
  inActiveProject?: boolean;
};

export type PriorityResult = {
  quadrant: Quadrant;
  important: boolean;
  importantReason: ImportantReason;
  urgent: boolean;
  urgentReason: UrgentReason;
};

/** Number of working days (counting today when it is one) a due date may be away and still be urgent. */
export const URGENT_WORKING_DAYS = 2;

function iso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The last day still counted as "due soon": the second working day counting today. */
export function urgentUntil(now: Date): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let counted = 0;
  for (;;) {
    const weekday = day.getDay();
    if (weekday !== 0 && weekday !== 6) counted += 1;
    if (counted === URGENT_WORKING_DAYS) return iso(day);
    day.setDate(day.getDate() + 1);
  }
}

export function quadrantOf(task: PriorityInput, now: Date): PriorityResult {
  const important = task.important ?? task.inActiveProject === true;
  const importantReason: ImportantReason = !important ? null : task.important === true ? 'marked' : 'project';
  let urgent: boolean;
  let urgentReason: UrgentReason = null;
  if (task.urgent === true) {
    urgent = true;
    urgentReason = 'marked';
  } else if (task.urgent === false || task.completedAt != null || task.dueDate == null) {
    urgent = false;
  } else if (task.dueDate < iso(now)) {
    urgent = true;
    urgentReason = 'overdue';
  } else {
    urgent = task.dueDate <= urgentUntil(now);
    urgentReason = urgent ? 'due-soon' : null;
  }
  const quadrant: Quadrant = important ? (urgent ? 1 : 2) : urgent ? 3 : 4;
  return { quadrant, important, importantReason, urgent, urgentReason };
}

export const QUADRANT_LABEL: Record<Quadrant, string> = {
  1: 'Urgent and important',
  2: 'Important, not urgent',
  3: 'Urgent, not important',
  4: 'Not urgent, not important',
};

/** A 0..3 priority (S-01, and the current task app on import in S-03) → importance/urgency marks. */
export function marksFromPriority(
  priority: number,
  isNew: boolean,
): { important?: boolean | null; urgent?: boolean | null } {
  switch (priority) {
    case 3:
      return { important: true, urgent: true };
    case 2:
      return { important: true, urgent: null };
    case 1:
      return { important: false, urgent: null };
    default:
      return isNew ? {} : { important: null, urgent: null };
  }
}
