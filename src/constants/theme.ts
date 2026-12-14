/**
 * Kairos palette — "Horizon" identity (design/identity/README.md): warm charcoal
 * and paper backgrounds with a coral accent for the moment that matters.
 * Keep `dark.background` in sync with the launch background in public/index.html
 * and public/manifest.json.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#1D1A17',
    background: '#FAF6F1',
    backgroundElement: '#FFFFFF',
    backgroundSelected: '#F0E6DB',
    textSecondary: '#6E6258',
    accent: '#D4472A',
    onAccent: '#FFFFFF',
  },
  dark: {
    text: '#F6EDE3',
    background: '#1D1A17',
    backgroundElement: '#2A2521',
    backgroundSelected: '#3A332D',
    textSecondary: '#B5A797',
    accent: '#FF6B4A',
    onAccent: '#FFFFFF',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
