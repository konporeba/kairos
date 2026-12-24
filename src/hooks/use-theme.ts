/**
 * The active palette (Day or Night). Learn more about light and dark modes:
 * https://docs.expo.dev/guides/color-schemes/
 */

import { Colors, Shadows } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

export function useTheme() {
  return Colors[useColorScheme()];
}

/** Card, raised and focus shadows for the active scheme (CSS box-shadow strings). */
export function useShadows() {
  return Shadows[useColorScheme()];
}
