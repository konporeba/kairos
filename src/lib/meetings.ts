// Meetings (S-05): busy blocks of a day for the plan, typed in or read from a work-calendar
// screenshot. Rules mirror the server's sync.apply_meeting_change. The device keeps the last
// two weeks and the days ahead.
import { hhmm } from '@/lib/settings';
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import { localDay } from '@/lib/tasks';

export type MeetingSource = 'owner' | 'screenshot';

export type Meeting = {
  id: string;
  planDate: string;
  /** "HH:MM". */
  startsAt: string;
  endsAt: string;
  title: string;
  source: MeetingSource;
  deletedAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type MeetingFields = Partial<{
  plan_date: string;
  starts_at: string;
  ends_at: string;
  title: string;
  source: MeetingSource;
  deleted_at: string | null;
}>;

/** Days back the device keeps meetings and day plans. */
export const KEPT_DAYS = 14;

/** The first day kept: KEPT_DAYS before today (device time). */
export function firstKeptDay(now: Date): string {
  const d = new Date(now);
  d.setDate(d.getDate() - KEPT_DAYS);
  return localDay(d);
}

const sourceOf = (value: unknown): MeetingSource => (value === 'screenshot' ? 'screenshot' : 'owner');
const titleOf = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');

export const meetingEntity: EntityDef<Meeting> = {
  name: 'meeting',
  table: 'meetings',
  columns: 'id, plan_date, starts_at, ends_at, title, source, deleted_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    planDate: row.plan_date as string,
    startsAt: hhmm(row.starts_at) ?? '00:00',
    endsAt: hhmm(row.ends_at) ?? '00:00',
    title: titleOf(row.title),
    source: sourceOf(row.source),
    deletedAt: (row.deleted_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: {
    plan_date: 'planDate',
    starts_at: 'startsAt',
    ends_at: 'endsAt',
    title: 'title',
    source: 'source',
    deleted_at: 'deletedAt',
  },
  create: (id, fields) => {
    const startsAt = hhmm(fields.starts_at);
    const endsAt = hhmm(fields.ends_at);
    if (typeof fields.plan_date !== 'string' || !startsAt || !endsAt) return null;
    return {
      id,
      planDate: fields.plan_date,
      startsAt,
      endsAt,
      title: titleOf(fields.title),
      source: sourceOf(fields.source),
      deletedAt: (fields.deleted_at as string | null | undefined) ?? null,
    };
  },
  normalise: (row) => ({
    ...row,
    startsAt: hhmm(row.startsAt) ?? row.startsAt,
    endsAt: hhmm(row.endsAt) ?? row.endsAt,
    title: titleOf(row.title),
    source: sourceOf(row.source),
  }),
  keep: (row, now) => row.deletedAt === null && row.planDate >= firstKeptDay(now),
  fullFetchFilters: (now) => [`plan_date.gte.${firstKeptDay(now)}`],
};

/** A day's live meetings, by start time. */
export function meetingsOn<T extends Meeting>(meetings: T[], planDate: string): T[] {
  return meetings
    .filter((m) => m.deletedAt === null && m.planDate === planDate)
    .sort((a, b) => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.id < b.id ? -1 : 1));
}
