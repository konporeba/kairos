import { useSyncExternalStore } from 'react';

import { currentAppearance, currentScheme, subscribeScheme } from '@/lib/appearance-store';

/**
 * The scheme Kairos shows now: light by day and dark in the evening by default, or the
 * owner's choice on Account → Appearance (src/lib/appearance.ts). Replaces React Native's
 * `useColorScheme`, which only follows the device.
 */
export function useColorScheme(): 'light' | 'dark' {
  return useSyncExternalStore(subscribeScheme, currentScheme, currentScheme);
}

/** This device's appearance prefs (mode, day and night start, temporary flip). */
export function useAppearance() {
  return useSyncExternalStore(subscribeScheme, currentAppearance, currentAppearance);
}
