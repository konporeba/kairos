// The live appearance: prefs from this device, the device's own scheme, and a timer that flips
// the scheme at the next scheduled switch (re-checked whenever the app returns to the
// foreground, since timers sleep in the background). On the web it also repaints the page
// behind the app, the browser's theme colour and the CSS variables used by src/global.css.
import { AppState, Appearance, Platform } from 'react-native';

import { Colors } from '@/constants/theme';
import {
  APPEARANCE_PREF,
  type AppearancePrefs,
  nextSwitchAt,
  parseAppearance,
  type Scheme,
  schemeAt,
  toggled,
} from '@/lib/appearance';
import { readPref, writePref } from '@/lib/device-prefs';

type Listener = () => void;

const listeners = new Set<Listener>();
let prefs: AppearancePrefs = parseAppearance(readPref(APPEARANCE_PREF));
let system: Scheme | null = deviceScheme();
let scheme: Scheme = schemeAt(prefs, new Date(), system);
let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;

function deviceScheme(): Scheme | null {
  const value = Appearance.getColorScheme();
  return value === 'dark' || value === 'light' ? value : null;
}

function emit() {
  for (const listener of listeners) listener();
}

/** Paints the page outside React for the web: background, theme-color, CSS variables. */
function paintWeb(next: Scheme, fade: boolean) {
  if (Platform.OS !== 'web') return;
  const doc = globalThis.document;
  if (!doc) return;
  const palette = Colors[next];
  const root = doc.documentElement;
  if (fade) {
    root.classList.add('kairos-scheme-fade');
    setTimeout(() => root.classList.remove('kairos-scheme-fade'), 700);
  }
  root.style.backgroundColor = palette.background;
  root.style.colorScheme = next;
  root.style.setProperty('--kairos-accent', palette.accent);
  root.style.setProperty('--kairos-marker', palette.marker);
  if (doc.body) doc.body.style.backgroundColor = palette.background;
  // One theme-color for the browser chrome, replacing the media-query pair the launch page set.
  doc.querySelectorAll('meta[name="theme-color"]').forEach((m, i) => {
    if (i === 0) {
      m.setAttribute('content', palette.background);
      m.removeAttribute('media');
    } else {
      m.remove();
    }
  });
}

function recompute(fade = true) {
  const next = schemeAt(prefs, new Date(), system);
  if (next !== scheme) {
    scheme = next;
    paintWeb(scheme, fade);
    emit();
  }
  schedule();
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (listeners.size === 0) return;
  const now = new Date();
  const times = [nextSwitchAt(prefs, now)?.getTime(), prefs.override ? Date.parse(prefs.override.until) : undefined].filter(
    (t): t is number => typeof t === 'number' && t > now.getTime(),
  );
  if (times.length === 0) return;
  // Wake just after the switch; cap long waits so a sleeping device re-checks soon after waking.
  const delay = Math.min(Math.min(...times) - now.getTime() + 500, 30 * 60 * 1000);
  timer = setTimeout(() => recompute(), delay);
}

function start() {
  if (started) return;
  started = true;
  paintWeb(scheme, false);
  Appearance.addChangeListener(() => {
    system = deviceScheme();
    recompute();
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'active') recompute();
  });
}

export function subscribeScheme(listener: Listener): () => void {
  start();
  listeners.add(listener);
  schedule();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

export function currentScheme(): Scheme {
  return scheme;
}

export function currentAppearance(): AppearancePrefs {
  return prefs;
}

/** Saves new prefs on this device and applies them at once. */
export function setAppearance(next: AppearancePrefs) {
  prefs = next;
  writePref(APPEARANCE_PREF, JSON.stringify(next));
  emit();
  recompute();
}

/** The sun/moon button: flips the scheme until the next scheduled switch. */
export function toggleScheme() {
  setAppearance(toggled(prefs, new Date(), system));
}
