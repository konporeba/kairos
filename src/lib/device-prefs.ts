// Small per-device choices that never sync (S-10): which "Due now" reminders were dismissed
// here, and which device time zone the owner chose to keep ignoring. Stored in localStorage
// on the web; in memory elsewhere (the native build is deferred).
const memory = new Map<string, string>();

function storage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readPref(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

export function writePref(key: string, value: string): void {
  memory.set(key, value);
  try {
    storage()?.setItem(key, value);
  } catch {
    // storage blocked: kept for this session only
  }
}

const DISMISSED = 'kairos-due-now-dismissed';
const KEEP_ZONE = 'kairos-keep-time-zone';
const COPY_LANGUAGE = 'kairos-ready-by-language';

/** "<task id>|<moment>" entries hidden from "Due now" on this device. */
export function dismissedReminders(): Set<string> {
  try {
    const parsed = JSON.parse(readPref(DISMISSED) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Hides one fired reminder; keeps only the latest 200 entries. */
export function dismissReminder(key: string): Set<string> {
  const next = [...dismissedReminders(), key].slice(-200);
  writePref(DISMISSED, JSON.stringify(next));
  return new Set(next);
}

/** The device zone the owner said to keep ignoring ("Keep"), if any. */
export function keptTimeZone(): string | null {
  return readPref(KEEP_ZONE);
}

export function keepTimeZone(deviceZone: string): void {
  writePref(KEEP_ZONE, deviceZone);
}

/** The language the ready-by text was last copied in on this device (S-20); Polish until then. */
export function copyLanguage(): 'pl' | 'en' {
  return readPref(COPY_LANGUAGE) === 'en' ? 'en' : 'pl';
}

export function rememberCopyLanguage(language: 'pl' | 'en'): void {
  writePref(COPY_LANGUAGE, language);
}
