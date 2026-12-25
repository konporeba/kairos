/**
 * Kairos design tokens — "Daylight" (design/identity/README.md, context/changes/design-refresh/).
 * Two schemes that follow the sun: Day (soft pastel paper, deep ink, mint accent) and Night
 * (deep indigo, mint accent). The scheme switches by the clock by default (src/lib/appearance.ts).
 * Keep `background` of both schemes in sync with the launch paint in public/index.html and
 * public/manifest.json.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    /** Body text and headings: deep ink. */
    text: '#151A2D',
    /** Supporting text (≥ 4.5:1 on every surface). */
    textSecondary: '#5A6177',
    /** Hints, placeholders and disabled labels (large or decorative use only). */
    textTertiary: '#8E95A9',
    /** Page background: soft pastel paper. */
    background: '#F4F5FA',
    /** Cards, sheets, inputs. */
    backgroundElement: '#FFFFFF',
    /** Muted fill: pressed rows, chips, segmented tracks, meeting blocks. */
    backgroundSelected: '#ECEEF6',
    /** Hairlines and card borders. */
    border: '#E2E5EF',
    /** Links, active tab, focus, the brand's mint-teal. */
    accent: '#0F766E',
    /** Tinted fill behind accent content (selected chips, AI notes). */
    accentSoft: '#DDF6F0',
    onAccent: '#FFFFFF',
    /** Primary buttons: ink on day, paper on night. */
    ink: '#151A2D',
    onInk: '#FFFFFF',
    /** The highlighter stroke under key words (the Kairos signature). */
    marker: '#A8F0DE',
    /** Overdue, errors, destructive actions. */
    danger: '#BE2F49',
    dangerSoft: '#FDE6EA',
    /** At risk, needs attention. */
    warning: '#9A5B0A',
    warningSoft: '#FFF1D9',
    success: '#13795B',
    successSoft: '#DDF6EA',
    /** Eisenhower quadrants: Q1 Do first, Q2 Schedule, Q3 Quick or hand off, Q4 Later. */
    q1: '#BE2F49',
    q1Soft: '#FFE5EA',
    q2: '#5B45C9',
    q2Soft: '#ECE8FF',
    q3: '#9A5B0A',
    q3Soft: '#FFF0D6',
    q4: '#4A6280',
    q4Soft: '#E6EEF8',
    /** Decorative backdrop: two soft glows and a dotted grid. */
    glowA: '#9FF0DD',
    glowB: '#D8CCFF',
    dots: '#151A2D',
    /** Scrim behind sheets and the command palette. */
    scrim: 'rgba(21, 26, 45, 0.32)',
  },
  dark: {
    text: '#EDF0F8',
    textSecondary: '#A6AEC4',
    textTertiary: '#6F7790',
    background: '#0C1020',
    backgroundElement: '#151A2C',
    backgroundSelected: '#1E2439',
    border: '#262D45',
    accent: '#5EE0C8',
    accentSoft: '#12302E',
    onAccent: '#06201C',
    ink: '#EDF0F8',
    onInk: '#0C1020',
    marker: '#1F5A52',
    danger: '#FF8FA3',
    dangerSoft: '#3A1B27',
    warning: '#F5C470',
    warningSoft: '#33280F',
    success: '#6FE3B5',
    successSoft: '#0F2E25',
    q1: '#FF9BAE',
    q1Soft: '#381B29',
    q2: '#BCADFF',
    q2Soft: '#25214A',
    q3: '#F5C470',
    q3Soft: '#33280F',
    q4: '#9FBBDC',
    q4Soft: '#18263A',
    glowA: '#1D6E66',
    glowB: '#3A2F86',
    dots: '#EDF0F8',
    scrim: 'rgba(3, 5, 12, 0.6)',
  },
} as const;

export type Scheme = keyof typeof Colors;
export type Palette = (typeof Colors)[Scheme];
export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

/** Quadrant colours by number, for badges, checkboxes and matrix cells. */
export function quadrantColours(palette: Palette, quadrant: 1 | 2 | 3 | 4): { fg: string; soft: string } {
  switch (quadrant) {
    case 1:
      return { fg: palette.q1, soft: palette.q1Soft };
    case 2:
      return { fg: palette.q2, soft: palette.q2Soft };
    case 3:
      return { fg: palette.q3, soft: palette.q3Soft };
    default:
      return { fg: palette.q4, soft: palette.q4Soft };
  }
}

/** Soft, layered shadows by day; borders carry the depth by night. CSS box-shadow syntax. */
export const Shadows = {
  light: {
    card: '0 1px 2px rgba(21, 26, 45, 0.04), 0 10px 28px -16px rgba(21, 26, 45, 0.18)',
    raised: '0 2px 6px rgba(21, 26, 45, 0.06), 0 22px 48px -20px rgba(21, 26, 45, 0.28)',
    focus: '0 0 0 4px rgba(15, 118, 110, 0.16)',
  },
  dark: {
    card: '0 1px 0 rgba(255, 255, 255, 0.03) inset, 0 12px 32px -18px rgba(0, 0, 0, 0.7)',
    raised: '0 1px 0 rgba(255, 255, 255, 0.05) inset, 0 24px 56px -20px rgba(0, 0, 0, 0.85)',
    focus: '0 0 0 4px rgba(94, 224, 200, 0.18)',
  },
} as const;

export type ShadowSet = (typeof Shadows)[Scheme];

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
    /** Geist, self-hosted in public/fonts (SIL OFL), declared in src/global.css. */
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

export const Radius = {
  sm: 8,
  md: 12,
  lg: 18,
  xl: 24,
  pill: 999,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
// Pages use the window's full width (owner's choice, 2026-12-25): no content cap.
/** Window width from which the web app shows a sidebar instead of the floating tab bar. */
export const WideBreakpoint = 960;
/** From this width the Tasks tab shows an open task in a third column (TickTick on the web). */
export const DetailBreakpoint = 1180;
