// The kinds of data that sync, in the order the engine fetches them.
import type { EntityDef, EntityName } from '@/lib/sync-model';
import { type Task, taskEntity } from '@/lib/tasks';

/** Rows per entity, as stored on the device. */
export type EntityRows = { task: Task[] };

export const ENTITIES: { [E in EntityName]: EntityDef<EntityRows[E][number]> } = {
  task: taskEntity,
};

export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

export function emptyRows(): EntityRows {
  return { task: [] };
}
