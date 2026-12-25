// Flat coloured tags, held as a set on each task (`Task.tagIds`). Tags sync like lists; a tag
// id that is unknown (not synced yet) or deleted is not shown. Rules mirror the server's
// sync.apply_tag_change.
import { expandName, listKey } from '@/lib/lists';
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import { listTasks, type Task } from '@/lib/tasks';

export type Tag = {
  id: string;
  name: string;
  colour: string | null;
  /** The interface icon the owner picked (round three); null = guessed from the name. */
  icon?: string | null;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type TagFields = Partial<{ name: string; colour: string | null; icon: string | null; deleted_at: string | null }>;

/** Deleted tags stay on the device this long, so Undo still finds them. */
const DELETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

export const tagEntity: EntityDef<Tag> = {
  name: 'tag',
  table: 'tags',
  columns: 'id, name, colour, icon, deleted_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    name: row.name as string,
    colour: (row.colour as string | null) ?? null,
    icon: (row.icon as string | null | undefined) ?? null,
    deletedAt: (row.deleted_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { name: 'name', colour: 'colour', icon: 'icon', deleted_at: 'deletedAt' },
  create: (id, fields) => ({
    id,
    name: (fields.name as string | undefined) ?? 'Untitled',
    colour: (fields.colour as string | null | undefined) ?? null,
    icon: (fields.icon as string | null | undefined) ?? null,
    deletedAt: (fields.deleted_at as string | null | undefined) ?? null,
  }),
  expand: expandName,
  // Rows stored on a device before round three have no icon.
  normalise: (row) => ({ ...row, icon: row.icon ?? null }),
  keep: (row, now) => row.deletedAt === null || now.getTime() - Date.parse(row.deletedAt) <= DELETED_KEPT_MS,
  fullFetchFilters: (now) => [`deleted_at.is.null,deleted_at.gte.${new Date(now.getTime() - DELETED_KEPT_MS).toISOString()}`],
};

/** Colours a tag can take (names, so they read the same in light and dark). */
export const TAG_COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey'] as const;

const byName = (a: Tag, b: Tag) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Live tags, by name. */
export function liveTags<T extends Tag>(tags: T[]): T[] {
  return tags.filter((t) => t.deletedAt === null).sort(byName);
}

/** The live tag a `#word` names (ignoring case, spaces and hyphens), or null. */
export function matchTag<T extends Tag>(word: string, tags: T[]): T | null {
  const wanted = listKey(word);
  if (!wanted) return null;
  return liveTags(tags).find((t) => listKey(t.name) === wanted) ?? null;
}

/** A task's live tags, by name. */
export function tagsOf(task: Pick<Task, 'tagIds'>, tags: Tag[]): Tag[] {
  const ids = new Set(task.tagIds);
  return liveTags(tags).filter((t) => ids.has(t.id));
}

/** Open and recently completed tasks carrying a tag, ordered like the List view. */
export function tasksWithTag<T extends Task>(tasks: T[], tagId: string, now: Date) {
  return listTasks(
    tasks.filter((t) => t.tagIds.includes(tagId)),
    now,
  );
}

/** Live tags with their open-task counts, by name. */
export function tagCounts(tags: Tag[], tasks: Task[]): { tag: Tag; open: number }[] {
  const counts = new Map<string, number>();
  for (const t of tasks) {
    if (t.deletedAt || t.completedAt) continue;
    for (const id of new Set(t.tagIds)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return liveTags(tags).map((tag) => ({ tag, open: counts.get(tag.id) ?? 0 }));
}
