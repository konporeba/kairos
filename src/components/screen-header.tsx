import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';

import { IconButton } from '@/components/button';
import { Kicker } from '@/components/kicker';
import { Marked } from '@/components/marked';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WideBreakpoint } from '@/constants/theme';

export function goBack(fallback: '/' | '/calendar' | '/matrix' | '/account' = '/') {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}

/**
 * The round back button at the top left of a pushed screen. With `rail`, it shows only on a
 * phone: on a wide window the place is in the icon rail, so the button would be noise.
 */
export function BackButton({ onPress, label = 'Back', rail = false }: { onPress?: () => void; label?: string; rail?: boolean }) {
  const wide = useWindowDimensions().width >= WideBreakpoint;
  if (rail && wide) return null;
  return <IconButton icon="chevronLeft" variant="outline" accessibilityLabel={label} role="link" onPress={onPress ?? (() => goBack())} />;
}

/**
 * The top of a screen: optional back button and actions on one row, then a mono kicker and a
 * large title whose `marked` part carries the highlighter stroke ("AI **activity**").
 */
export function ScreenHeader({
  title,
  marked,
  kicker,
  subtitle,
  back = false,
  onBack,
  rail = false,
  right,
  children,
  style,
}: {
  title: string;
  /** Words of the title to highlight; must appear in `title`. */
  marked?: string;
  kicker?: string;
  subtitle?: ReactNode;
  back?: boolean;
  onBack?: () => void;
  /** The back button shows only on a phone (the place is in the rail). */
  rail?: boolean;
  right?: ReactNode;
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const at = marked ? title.indexOf(marked) : -1;
  return (
    <View style={[styles.wrap, style]}>
      {back || right ? (
        <View style={styles.bar}>
          {back ? <BackButton onPress={onBack} rail={rail} /> : <View />}
          {right ? <View style={styles.right}>{right}</View> : null}
        </View>
      ) : null}
      <View style={styles.titles}>
        {kicker ? <Kicker>{kicker}</Kicker> : null}
        <ThemedText type="subtitle" role="heading" aria-level={1}>
          {at >= 0 && marked ? (
            <>
              {title.slice(0, at)}
              <Marked>{marked}</Marked>
              {title.slice(at + marked.length)}
            </>
          ) : (
            title
          )}
        </ThemedText>
        {typeof subtitle === 'string' ? (
          <ThemedText type="small" themeColor="textSecondary">
            {subtitle}
          </ThemedText>
        ) : (
          subtitle
        )}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.three,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  titles: {
    gap: Spacing.two,
  },
});

/** The kicker and large title of a screen whose back button and actions sit elsewhere. */
export function ScreenTitle({ title, marked, kicker }: { title: string; marked?: string; kicker?: string }) {
  const at = marked ? title.indexOf(marked) : -1;
  return (
    <View style={styles.titles}>
      {kicker ? <Kicker>{kicker}</Kicker> : null}
      <ThemedText type="subtitle" role="heading" aria-level={1}>
        {at >= 0 && marked ? (
          <>
            {title.slice(0, at)}
            <Marked>{marked}</Marked>
            {title.slice(at + marked.length)}
          </>
        ) : (
          title
        )}
      </ThemedText>
    </View>
  );
}
