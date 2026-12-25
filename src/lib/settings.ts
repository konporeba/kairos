// The owner's preferences that sync (S-05): the work day and the best hours for important,
// not urgent work; the work days (S-07), the weekdays that count as working time; and the time
// zone (S-10) reminders fire in; when follow-up nudges arrive (S-11); and when the weekly summary
// is made (S-27); where research looks (S-28). One row per owner, its id is the owner id. Rules mirror the server's
// sync.apply_setting_change.
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';

export type Settings = {
  id: string;
  /** "HH:MM" (24 h). */
  workStart: string;
  workEnd: string;
  bestStart: string;
  bestEnd: string;
  /** ISO weekdays (Monday = 1 … Sunday = 7), sorted, at least one. */
  workDays: number[];
  /** IANA zone the server uses for reminders, the roll-over and "today" (S-10). */
  timeZone: string;
  /** "HH:MM": when follow-up nudges arrive, in the owner's time zone (S-11). */
  followUpTime: string;
  /** ISO weekday (Monday = 1 … Sunday = 7) the weekly summary is made on (S-27). */
  reviewDay: number;
  /** "HH:MM": when the weekly summary is made and pushed, in the owner's time zone (S-27). */
  reviewTime: string;
  /** Where nearby research looks, as the owner typed it ("Kraków, Podgórze"); null = not set (S-28). */
  homeArea: string | null;
  /** How far nearby research looks from the home area, in km (S-28). */
  researchRadiusKm: ResearchRadius;
  /** Names that mean the owner in meeting notes, besides Wispr's (round three). */
  ownerNames: string[];
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

export type SettingFields = Partial<{ work_start: string; work_end: string; best_start: string; best_end: string; work_days: number[]; time_zone: string; follow_up_time: string; review_day: number; review_time: string; home_area: string | null; research_radius_km: ResearchRadius; owner_names: string[] }>;

/** The radii nearby research can use, in km (owner_settings.research_radius_km). */
export const RESEARCH_RADII = [10, 25, 50] as const;
export type ResearchRadius = (typeof RESEARCH_RADII)[number];

/** The server's default radius. */
export const DEFAULT_RESEARCH_RADIUS: ResearchRadius = 25;

/** At most this many names that mean the owner, each at most 80 characters (owner_settings.owner_names). */
export const OWNER_NAMES_MAX = 8;
export const OWNER_NAME_LENGTH = 80;

/** Names as the server keeps them: tidied, blanks and repeats (any case) dropped. */
export function ownerNamesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== 'string') continue;
    const n = v.replace(/\s+/g, ' ').trim();
    if (n && !out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
  }
  return out;
}

/** Names typed as "Konrad Poręba, Konrad, KP": split on commas and new lines. */
export function parseOwnerNames(text: string): string[] {
  return ownerNamesOf(text.split(/[,\n;]/));
}

/** Why typed names can't be saved, or null when they can. */
export function ownerNamesProblem(text: string): string | null {
  const names = parseOwnerNames(text);
  if (names.length > OWNER_NAMES_MAX) return `At most ${OWNER_NAMES_MAX} names.`;
  if (names.some((n) => n.length > OWNER_NAME_LENGTH)) return `Keep each name under ${OWNER_NAME_LENGTH} characters.`;
  return null;
}

/** The longest home area the server keeps. */
export const HOME_AREA_MAX = 120;

/** A stored or typed radius, else 25 km. */
export function researchRadiusOf(value: unknown): ResearchRadius {
  const km = Number(value);
  return (RESEARCH_RADII as readonly number[]).includes(km) ? (km as ResearchRadius) : DEFAULT_RESEARCH_RADIUS;
}

/** A home area tidied as the server stores it (spaces collapsed, trimmed); null when blank or not text. */
export function homeAreaOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const area = value.replace(/\s+/g, ' ').trim();
  return area === '' ? null : area;
}

/** Why a typed home area can't be saved, or null when it can (blank clears it). */
export function homeAreaProblem(value: string): string | null {
  const area = homeAreaOf(value);
  return area !== null && area.length > HOME_AREA_MAX ? `Keep it under ${HOME_AREA_MAX} characters, e.g. "Kraków, Podgórze".` : null;
}

export const DEFAULT_HOURS = { workStart: '08:00', workEnd: '17:00', bestStart: '08:00', bestEnd: '11:00' } as const;

/** The server's default follow-up time (owner_settings.follow_up_time). */
export const DEFAULT_FOLLOW_UP_TIME = '09:00';

/** The server's default weekly review day and time (owner_settings.review_day / review_time). */
export const DEFAULT_REVIEW_DAY = 7;
export const DEFAULT_REVIEW_TIME = '18:00';

/** A stored or typed review day (1–7), else Sunday. */
export function reviewDayOf(value: unknown): number {
  const day = Number(value);
  return Number.isInteger(day) && day >= 1 && day <= 7 ? day : DEFAULT_REVIEW_DAY;
}

/** The server's default zone (owner_settings.time_zone). */
export const DEFAULT_TIME_ZONE = 'Europe/Warsaw';

/** A zone this device knows, else the default (like the server's sync.owner_time_zone). */
export function timeZoneOf(value: unknown): string {
  if (typeof value !== 'string' || value === '') return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** Monday–Friday. */
export const DEFAULT_WORK_DAYS: readonly number[] = [1, 2, 3, 4, 5];

/** A stored or typed work-day set, sorted; the default when it is not a valid non-empty set of 1–7. */
export function workDaysOf(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) return [...DEFAULT_WORK_DAYS];
  const days = value.map(Number);
  if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 7) || new Set(days).size !== days.length) return [...DEFAULT_WORK_DAYS];
  return days.sort((a, b) => a - b);
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** ISO weekday → "Mon" … "Sun". */
export function weekdayName(iso: number): string {
  return DAY_NAMES[iso - 1] ?? '';
}

/** "Mon–Fri", "Every day", or "Mon, Wed, Fri" for a sorted work-day set. */
export function workDaysLabel(days: readonly number[]): string {
  if (days.length === 7) return 'Every day';
  const consecutive = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  if (consecutive) return `${weekdayName(days[0])}–${weekdayName(days[days.length - 1])}`;
  return days.map(weekdayName).join(', ');
}

/** Whether a "YYYY-MM-DD" falls on one of the owner's work days. */
export function isWorkDay(date: string, settings: Pick<Settings, 'workDays'>): boolean {
  const iso = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  return settings.workDays.includes(iso);
}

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
  columns: 'id, work_start, work_end, best_start, best_end, work_days, time_zone, follow_up_time, review_day, review_time, home_area, research_radius_km, owner_names, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    workStart: timeOr(row.work_start, DEFAULT_HOURS.workStart),
    workEnd: timeOr(row.work_end, DEFAULT_HOURS.workEnd),
    bestStart: timeOr(row.best_start, DEFAULT_HOURS.bestStart),
    bestEnd: timeOr(row.best_end, DEFAULT_HOURS.bestEnd),
    workDays: workDaysOf(row.work_days),
    timeZone: timeZoneOf(row.time_zone),
    followUpTime: timeOr(row.follow_up_time, DEFAULT_FOLLOW_UP_TIME),
    reviewDay: reviewDayOf(row.review_day),
    reviewTime: timeOr(row.review_time, DEFAULT_REVIEW_TIME),
    homeArea: homeAreaOf(row.home_area),
    researchRadiusKm: researchRadiusOf(row.research_radius_km),
    ownerNames: ownerNamesOf(row.owner_names),
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { work_start: 'workStart', work_end: 'workEnd', best_start: 'bestStart', best_end: 'bestEnd', work_days: 'workDays', time_zone: 'timeZone', follow_up_time: 'followUpTime', review_day: 'reviewDay', review_time: 'reviewTime', home_area: 'homeArea', research_radius_km: 'researchRadiusKm', owner_names: 'ownerNames' },
  create: (id, fields) => ({
    id,
    workStart: timeOr(fields.work_start, DEFAULT_HOURS.workStart),
    workEnd: timeOr(fields.work_end, DEFAULT_HOURS.workEnd),
    bestStart: timeOr(fields.best_start, DEFAULT_HOURS.bestStart),
    bestEnd: timeOr(fields.best_end, DEFAULT_HOURS.bestEnd),
    workDays: workDaysOf(fields.work_days),
    timeZone: timeZoneOf(fields.time_zone),
    followUpTime: timeOr(fields.follow_up_time, DEFAULT_FOLLOW_UP_TIME),
    reviewDay: reviewDayOf(fields.review_day),
    reviewTime: timeOr(fields.review_time, DEFAULT_REVIEW_TIME),
    homeArea: homeAreaOf(fields.home_area),
    researchRadiusKm: researchRadiusOf(fields.research_radius_km),
    ownerNames: ownerNamesOf(fields.owner_names),
  }),
  // A merged change may carry the server's unsorted or invalid form: store the clean set.
  // Rows stored on a device before S-10 have no time zone, before S-11 no follow-up time: the
  // server defaults (and before S-27, no review day or time; before S-28, no home area or radius).
  normalise: (row) => ({
    ...row,
    workDays: workDaysOf(row.workDays),
    timeZone: timeZoneOf(row.timeZone),
    followUpTime: timeOr(row.followUpTime, DEFAULT_FOLLOW_UP_TIME),
    reviewDay: reviewDayOf(row.reviewDay),
    reviewTime: timeOr(row.reviewTime, DEFAULT_REVIEW_TIME),
    homeArea: homeAreaOf(row.homeArea),
    researchRadiusKm: researchRadiusOf(row.researchRadiusKm),
    ownerNames: ownerNamesOf(row.ownerNames),
  }),
  keep: () => true,
  fullFetchFilters: () => [],
};

/** The owner's settings, or the defaults before any are stored. */
export function settingsOf(rows: Settings[], ownerId: string): Settings {
  return (
    rows.find((r) => r.id === ownerId) ?? { id: ownerId, ...DEFAULT_HOURS, workDays: [...DEFAULT_WORK_DAYS], timeZone: DEFAULT_TIME_ZONE, followUpTime: DEFAULT_FOLLOW_UP_TIME, reviewDay: DEFAULT_REVIEW_DAY, reviewTime: DEFAULT_REVIEW_TIME, homeArea: null, researchRadiusKm: DEFAULT_RESEARCH_RADIUS, ownerNames: [], fieldEditedAt: {}, fieldSource: {} }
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
