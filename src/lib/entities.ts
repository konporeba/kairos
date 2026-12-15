// The kinds of data that sync, in the order the engine fetches them.
import { type Folder, folderEntity, type List, listEntity } from '@/lib/lists';
import type { EntityDef, EntityName } from '@/lib/sync-model';
import { type Task, taskEntity } from '@/lib/tasks';

/** Rows per entity, as stored on the device. */
export type EntityRows = { folder: Folder[]; list: List[]; task: Task[] };

export const ENTITIES: { [E in EntityName]: EntityDef<EntityRows[E][number]> } = {
  folder: folderEntity,
  list: listEntity,
  task: taskEntity,
};

export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

export function emptyRows(): EntityRows {
  return { folder: [], list: [], task: [] };
}
