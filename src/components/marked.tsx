import type { ReactNode } from 'react';
import { StyleSheet, Text, type TextStyle } from 'react-native';

import { useTheme } from '@/hooks/use-theme';
import { isWeb, webOnly } from '@/lib/web-style';

/**
 * The Kairos signature: a highlighter stroke under the words that matter ("Your day is
 * **planned.**"). Nest it inside a ThemedText. On the web the stroke covers the lower part of
 * the line and sweeps in from the left; it wraps cleanly across lines.
 */
export function Marked({
  children,
  colour,
  delay = 120,
  animate = true,
}: {
  children: ReactNode;
  /** Defaults to the scheme's mint marker. */
  colour?: string;
  /** Milliseconds before the stroke sweeps in. */
  delay?: number;
  animate?: boolean;
}) {
  const theme = useTheme();
  const stroke = colour ?? theme.marker;
  const style: TextStyle[] = isWeb
    ? [
        webOnly<TextStyle>({
          backgroundImage: `linear-gradient(180deg, transparent 0%, transparent 56%, ${stroke} 56%, ${stroke} 93%, transparent 93%)`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: '100% 100%',
          boxDecorationBreak: 'clone',
          WebkitBoxDecorationBreak: 'clone',
          paddingLeft: 3,
          paddingRight: 3,
          marginLeft: -3,
          marginRight: -3,
        }),
        animate ? styles.sweep : {},
        animate ? webOnly<TextStyle>({ animationDelay: `${delay}ms` }) : {},
      ]
    : [{ backgroundColor: stroke }];
  return <Text style={style}>{children}</Text>;
}

const styles = StyleSheet.create({
  sweep: webOnly<TextStyle>({
    animationKeyframes: [{ '0%': { backgroundSize: '0% 100%' }, '100%': { backgroundSize: '100% 100%' } }],
    animationDuration: '700ms',
    animationTimingFunction: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
    animationFillMode: 'both',
  }),
});
