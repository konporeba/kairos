import { Platform, StyleSheet, Text, type TextProps } from 'react-native';

import { Fonts, ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type TextType =
  | 'default'
  | 'title'
  | 'display'
  | 'subtitle'
  | 'headline'
  | 'small'
  | 'smallBold'
  | 'caption'
  | 'kicker'
  | 'mono'
  | 'link'
  | 'linkPrimary'
  | 'code';

export type ThemedTextProps = TextProps & {
  type?: TextType;
  themeColor?: ThemeColor;
};

/**
 * Text in the Kairos type scale: Geist for reading, Geist Mono for kickers, badges, times and
 * figures (the "—— 03 · SHORTLIST" voice). Every text in the app goes through here, so the
 * typeface and colours change in one place.
 */
export function ThemedText({ style, type = 'default', themeColor, ...rest }: ThemedTextProps) {
  const theme = useTheme();
  const colour =
    themeColor !== undefined
      ? theme[themeColor]
      : type === 'kicker'
        ? theme.accent
        : type === 'link' || type === 'linkPrimary'
          ? theme.accent
          : theme.text;

  return <Text style={[styles.base, { color: colour }, styles[type], style]} {...rest} />;
}

const styles = StyleSheet.create({
  base: {
    fontFamily: Fonts.sans,
  },
  small: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: 400,
  },
  smallBold: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: 600,
    letterSpacing: -0.1,
  },
  caption: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: 500,
  },
  default: {
    fontSize: 16,
    lineHeight: 23,
    fontWeight: 400,
    letterSpacing: -0.1,
  },
  headline: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: 600,
    letterSpacing: -0.35,
  },
  subtitle: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: 700,
    letterSpacing: -1,
  },
  display: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: 700,
    letterSpacing: -1.3,
  },
  title: {
    fontSize: 44,
    lineHeight: 48,
    fontWeight: 700,
    letterSpacing: -1.8,
  },
  kicker: {
    fontFamily: Fonts.mono,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: 600,
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  },
  mono: {
    fontFamily: Fonts.mono,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: 500,
    letterSpacing: 0.2,
  },
  link: {
    lineHeight: 20,
    fontSize: 14,
    fontWeight: 500,
  },
  linkPrimary: {
    lineHeight: 20,
    fontSize: 14,
    fontWeight: 600,
  },
  code: {
    fontFamily: Fonts.mono,
    fontWeight: Platform.select({ android: 700 }) ?? 500,
    fontSize: 12,
  },
});
