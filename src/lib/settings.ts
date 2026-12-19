// The owner's preferences that sync (S-05): the work day and the best hours for important,
// not urgent work. One row per owner, its id is the owner id. Rules mirror the server's
// sync.apply_setting_change.
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';

export type Settings = {
  id: string;
  /** "HH:MM" (24 h). */
  workStart: string;
  workEnd: string;
  bestStart: string;
  bestEnd: string;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type SettingFields = Partial<{ work_start: string; work_end: string; best_start: string; best_end: string }>;

export const DEFAULT_HOURS = { workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00' } as const;

/** "HH:MM" from a server time ("08:00:00") or a typed one ("8:00"); null when it is not a time. */
export function hhmm(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/**
 * "HH:MM" from what the owner typed. The iPhone number keypad has no colon, so digits alone
 * work too ("9" → 09:00, "930" → 09:30, "0930" → 09:30), as do "9.30", "9,30" and "9 30".
 */
export function typedTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const exact = hhmm(text);
  if (exact) return exact;
  const sep = /^(\d{1,2})[.,\s](\d{2})$/.exec(text);
  if (sep) return hhmm(`${sep[1]}:${sep[2]}`);
  if (!/^\d{1,4}$/.test(text)) return null;
  if (text.length <= 2) return hhmm(`${text}:00`);
  return hhmm(`${text.slice(0, -2)}:${text.slice(-2)}`);
}

/** Minutes since midnight of an "HH:MM". */
export function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

const timeOr = (value: unknown, fallback: string) => hhmm(value) ?? fallback;

export const settingEntity: EntityDef<Settings> = {
  name: 'setting',
  table: 'owner_settings',
  columns: 'id, work_start, work_end, best_start, best_end, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    workStart: timeOr(row.work_start, DEFAULT_HOURS.workStart),
    workEnd: timeOr(row.work_end, DEFAULT_HOURS.workEnd),
    bestStart: timeOr(row.best_start, DEFAULT_HOURS.bestStart),
    bestEnd: timeOr(row.best_end, DEFAULT_HOURS.bestEnd),
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { work_start: 'workStart', work_end: 'workEnd', best_start: 'bestStart', best_end: 'bestEnd' },
  create: (id, fields) => ({
    id,
    workStart: timeOr(fields.work_start, DEFAULT_HOURS.workStart),
    workEnd: timeOr(fields.work_end, DEFAULT_HOURS.workEnd),
    bestStart: timeOr(fields.best_start, DEFAULT_HOURS.bestStart),
    bestEnd: timeOr(fields.best_end, DEFAULT_HOURS.bestEnd),
  }),
  normalise: (row) => row,
  keep: () => true,
  fullFetchFilters: () => [],
};

/** The owner's settings, or the defaults before any are stored. */
export function settingsOf(rows: Settings[], ownerId: string): Settings {
  return (
    rows.find((r) => r.id === ownerId) ?? { id: ownerId, ...DEFAULT_HOURS, fieldEditedAt: {}, fieldSource: {} }
  );
}

/**
 * Why a work day / best hours pair can't be saved, or null when it can: each range starts
 * before it ends, and the best hours sit inside the work day.
 */
export function hoursProblem(h: { workStart: string; workEnd: string; bestStart: string; bestEnd: string }): string | null {
  const [ws, we, bs, be] = [h.workStart, h.workEnd, h.bestStart, h.bestEnd].map(typedTime);
  if (!ws || !we || !bs || !be) return 'Use times like 08:00 (or just 0800).';
  if (minutesOf(ws) >= minutesOf(we)) return 'The work day must start before it ends.';
  if (minutesOf(bs) >= minutesOf(be)) return 'Best hours must start before they end.';
  if (minutesOf(bs) < minutesOf(ws) || minutesOf(be) > minutesOf(we)) return 'Best hours must be inside the work day.';
  return null;
}
