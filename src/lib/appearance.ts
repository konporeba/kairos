/**
 * Light by day, dark in the evening (pure rules, unit-tested). The choice is per device and
 * never syncs: a phone on the night stand and a desk monitor can differ.
 *
 * - `auto` (default): light from `dayStart`, dark from `nightStart`, by the device clock.
 * - `light` / `dark`: always that scheme.
 * - `system`: follow the device's own light/dark setting.
 *
 * The sun/moon button flips the scheme until the next scheduled switch (`override`), so the
 * schedule takes over again by itself. public/index.html repeats `schemeAt` for the launch
 * paint before the bundle loads: keep the two in step.
 */

export type Scheme = 'light' | 'dark';
export type AppearanceMode = 'auto' | 'light' | 'dark' | 'system';

export type AppearancePrefs = {
  mode: AppearanceMode;
  /** "HH:MM", when the light scheme starts in auto mode. */
  dayStart: string;
  /** "HH:MM", when the dark scheme starts in auto mode. */
  nightStart: string;
  /** A temporary flip from the sun/moon button: that scheme until `until` (ISO instant). */
  override?: { scheme: Scheme; until: string } | null;
};

export const DEFAULT_APPEARANCE: AppearancePrefs = {
  mode: 'auto',
  dayStart: '07:00',
  nightStart: '19:00',
  override: null,
};

export const APPEARANCE_PREF = 'kairos-appearance';

const MODES: readonly AppearanceMode[] = ['auto', 'light', 'dark', 'system'];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOfDay(hhmm: string): number {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

/** Stored prefs, with anything malformed replaced by the default. */
export function parseAppearance(raw: string | null): AppearancePrefs {
  if (!raw) return { ...DEFAULT_APPEARANCE };
  try {
    const value = JSON.parse(raw) as Partial<AppearancePrefs>;
    const mode = MODES.includes(value.mode as AppearanceMode) ? (value.mode as AppearanceMode) : 'auto';
    const dayStart = typeof value.dayStart === 'string' && HHMM.test(value.dayStart) ? value.dayStart : DEFAULT_APPEARANCE.dayStart;
    const nightStart =
      typeof value.nightStart === 'string' && HHMM.test(value.nightStart) ? value.nightStart : DEFAULT_APPEARANCE.nightStart;
    const o = value.override;
    const override =
      o && (o.scheme === 'light' || o.scheme === 'dark') && typeof o.until === 'string' && !Number.isNaN(Date.parse(o.until))
        ? { scheme: o.scheme, until: o.until }
        : null;
    return { mode, dayStart, nightStart, override };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

/** The scheme the schedule gives at `now`, ignoring any override. */
export function scheduledScheme(prefs: AppearancePrefs, now: Date, system: Scheme | null): Scheme {
  switch (prefs.mode) {
    case 'light':
      return 'light';
    case 'dark':
      return 'dark';
    case 'system':
      return system ?? 'light';
    default: {
      const day = minutesOfDay(prefs.dayStart);
      const night = minutesOfDay(prefs.nightStart);
      if (day === night) return 'light';
      const at = now.getHours() * 60 + now.getMinutes();
      // Day runs from dayStart up to nightStart, wrapping past midnight when night comes first.
      const isDay = day < night ? at >= day && at < night : at >= day || at < night;
      return isDay ? 'light' : 'dark';
    }
  }
}

/** The scheme to show at `now`: a live override wins, then the schedule. */
export function schemeAt(prefs: AppearancePrefs, now: Date, system: Scheme | null): Scheme {
  if (prefs.override && Date.parse(prefs.override.until) > now.getTime()) return prefs.override.scheme;
  return scheduledScheme(prefs, now, system);
}

/** The next moment the auto schedule switches after `now`, or null outside auto mode. */
export function nextSwitchAt(prefs: AppearancePrefs, now: Date): Date | null {
  if (prefs.mode !== 'auto') return null;
  const day = minutesOfDay(prefs.dayStart);
  const night = minutesOfDay(prefs.nightStart);
  if (day === night) return null;
  const at = now.getHours() * 60 + now.getMinutes();
  const candidates = [day, night].map((target) => {
    const d = new Date(now);
    d.setSeconds(0, 0);
    d.setHours(Math.floor(target / 60), target % 60);
    if (target <= at) d.setDate(d.getDate() + 1);
    return d;
  });
  return candidates[0].getTime() < candidates[1].getTime() ? candidates[0] : candidates[1];
}

/**
 * The prefs after the sun/moon button: in auto (and system) mode it flips the scheme until the
 * next switch (or 12 hours, when the schedule never switches); a second tap removes the flip.
 * In light/dark mode it swaps the fixed mode.
 */
export function toggled(prefs: AppearancePrefs, now: Date, system: Scheme | null): AppearancePrefs {
  const current = schemeAt(prefs, now, system);
  const flip: Scheme = current === 'dark' ? 'light' : 'dark';
  if (prefs.mode === 'light' || prefs.mode === 'dark') return { ...prefs, mode: flip, override: null };
  if (prefs.override && Date.parse(prefs.override.until) > now.getTime()) return { ...prefs, override: null };
  const until =
    (prefs.mode === 'auto' ? nextSwitchAt(prefs, now) : null) ?? new Date(now.getTime() + 12 * 60 * 60 * 1000);
  return { ...prefs, override: { scheme: flip, until: until.toISOString() } };
}

/** One line for Account, e.g. "Light from 07:00 · dark from 19:00". */
export function scheduleLabel(prefs: AppearancePrefs): string {
  switch (prefs.mode) {
    case 'light':
      return 'Always light';
    case 'dark':
      return 'Always dark';
    case 'system':
      return "Follows this device's setting";
    default:
      return `Light from ${prefs.dayStart} · dark from ${prefs.nightStart}`;
  }
}
