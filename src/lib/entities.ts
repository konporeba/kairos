// The kinds of data that sync, in the order the engine fetches them.
import { type AiChange, aiChangeEntity } from '@/lib/ai-changes';
import { type Folder, folderEntity, type List, listEntity } from '@/lib/lists';
import type { EntityDef, EntityName } from '@/lib/sync-model';
import { type Tag, tagEntity } from '@/lib/tags';
import { type Task, taskEntity } from '@/lib/tasks';

/** Rows per entity, as stored on the device. */
export type EntityRows = { folder: Folder[]; list: List[]; tag: Tag[]; task: Task[]; ai_change: AiChange[] };

export const ENTITIES: { [E in EntityName]: EntityDef<EntityRows[E][number]> } = {
  folder: folderEntity,
  list: listEntity,
  tag: tagEntity,
  task: taskEntity,
  ai_change: aiChangeEntity,
};

export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

export function emptyRows(): EntityRows {
  return { folder: [], list: [], tag: [], task: [], ai_change: [] };
}
