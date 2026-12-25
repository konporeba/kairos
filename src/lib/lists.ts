// Folders hold lists; a task is in at most one list, and a task whose list is unknown (not
// synced yet) or deleted is in the Inbox. Both sync like tasks (see sync-model.ts); the rules
// here mirror the server's sync.apply_folder_change / sync.apply_list_change.
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import { listTasks, type Task } from '@/lib/tasks';

export type Folder = {
  id: string;
  name: string;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type List = {
  id: string;
  name: string;
  /** null, unknown or deleted = not in a folder. */
  folderId: string | null;
  colour: string | null;
  /** The interface icon the owner picked (round three); null = guessed from the name. */
  icon?: string | null;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type FolderFields = Partial<{ name: string; deleted_at: string | null }>;
export type ListFields = Partial<{ name: string; folder_id: string | null; colour: string | null; icon: string | null; deleted_at: string | null }>;

/** Deleted folders and lists stay on the device this long, so Undo still finds them. */
const DELETED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

const keepUnlessLongDeleted = (row: { deletedAt: string | null }, now: Date) =>
  row.deletedAt === null || now.getTime() - Date.parse(row.deletedAt) <= DELETED_KEPT_MS;

const deletedWindow = (now: Date) => [`deleted_at.is.null,deleted_at.gte.${new Date(now.getTime() - DELETED_KEPT_MS).toISOString()}`];

/** Like the server: names are trimmed; a blank name keeps the previous one (a new row is "Untitled"). */
export function expandName(fields: Record<string, unknown>, isNew: boolean): Record<string, unknown> {
  if (!('name' in fields)) return fields;
  const name = typeof fields.name === 'string' ? fields.name.trim() : '';
  if (name) return { ...fields, name };
  if (isNew) return { ...fields, name: 'Untitled' };
  const { name: _blank, ...rest } = fields;
  return rest;
}

const syncColumns = 'deleted_at, field_edited_at, field_source, updated_at';

export const folderEntity: EntityDef<Folder> = {
  name: 'folder',
  table: 'folders',
  columns: `id, name, ${syncColumns}`,
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    name: row.name as string,
    deletedAt: (row.deleted_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { name: 'name', deleted_at: 'deletedAt' },
  create: (id, fields) => ({
    id,
    name: (fields.name as string | undefined) ?? 'Untitled',
    deletedAt: (fields.deleted_at as string | null | undefined) ?? null,
  }),
  expand: expandName,
  normalise: (row) => row,
  keep: keepUnlessLongDeleted,
  fullFetchFilters: deletedWindow,
};

export const listEntity: EntityDef<List> = {
  name: 'list',
  table: 'lists',
  columns: `id, name, folder_id, colour, icon, ${syncColumns}`,
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    name: row.name as string,
    folderId: (row.folder_id as string | null) ?? null,
    colour: (row.colour as string | null) ?? null,
    icon: (row.icon as string | null | undefined) ?? null,
    deletedAt: (row.deleted_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { name: 'name', folder_id: 'folderId', colour: 'colour', icon: 'icon', deleted_at: 'deletedAt' },
  create: (id, fields) => ({
    id,
    name: (fields.name as string | undefined) ?? 'Untitled',
    folderId: (fields.folder_id as string | null | undefined) ?? null,
    colour: (fields.colour as string | null | undefined) ?? null,
    icon: (fields.icon as string | null | undefined) ?? null,
    deletedAt: (fields.deleted_at as string | null | undefined) ?? null,
  }),
  expand: expandName,
  // Rows stored on a device before round three have no icon.
  normalise: (row) => ({ ...row, icon: row.icon ?? null }),
  keep: keepUnlessLongDeleted,
  fullFetchFilters: deletedWindow,
};

const byName = <T extends { name: string; id: string }>(a: T, b: T) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Names compare ignoring case, spaces and hyphens: "~homeimprovement" finds "Home Improvement". */
export function listKey(name: string): string {
  return name.toLowerCase().replace(/[\s\-_]+/g, '');
}

/** The live list a `~word` names, or null. */
export function matchList<L extends { id: string; name: string; deletedAt: string | null }>(word: string, lists: L[]): L | null {
  const wanted = listKey(word);
  if (!wanted) return null;
  return lists.filter((l) => l.deletedAt === null && listKey(l.name) === wanted).sort(byName)[0] ?? null;
}

/** The task's list when it is live; null (Inbox) when none, unknown or deleted. */
export function liveListId(task: Pick<Task, 'listId'>, liveIds: Set<string>): string | null {
  return task.listId != null && liveIds.has(task.listId) ? task.listId : null;
}

export function liveListIds(lists: List[]): Set<string> {
  return new Set(lists.filter((l) => l.deletedAt === null).map((l) => l.id));
}

/** Open and recently completed tasks of one list (null = Inbox), ordered like the List view. */
export function tasksInList<T extends Task>(tasks: T[], lists: List[], listId: string | null, now: Date) {
  const live = liveListIds(lists);
  return listTasks(
    tasks.filter((t) => liveListId(t, live) === listId),
    now,
  );
}

export type ListEntry = { list: List; open: number };
export type ListTree = {
  inbox: number;
  all: number;
  folders: { folder: Folder; lists: ListEntry[] }[];
  /** Lists not in a (live) folder. */
  loose: ListEntry[];
};

/** Inbox, folders with their lists, and lists outside folders, each with its open-task count; by name. */
export function listTree(folders: Folder[], lists: List[], tasks: Task[]): ListTree {
  const liveLists = lists.filter((l) => l.deletedAt === null).sort(byName);
  const liveFolders = folders.filter((f) => f.deletedAt === null).sort(byName);
  const ids = new Set(liveLists.map((l) => l.id));
  const counts = new Map<string | null, number>();
  let all = 0;
  for (const t of tasks) {
    if (t.deletedAt || t.completedAt) continue;
    all += 1;
    const id = liveListId(t, ids);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const entry = (list: List): ListEntry => ({ list, open: counts.get(list.id) ?? 0 });
  const folderIds = new Set(liveFolders.map((f) => f.id));
  return {
    inbox: counts.get(null) ?? 0,
    all,
    folders: liveFolders.map((folder) => ({ folder, lists: liveLists.filter((l) => l.folderId === folder.id).map(entry) })),
    loose: liveLists.filter((l) => l.folderId === null || !folderIds.has(l.folderId)).map(entry),
  };
}
