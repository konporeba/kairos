import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Backdrop } from '@/components/backdrop';
import { Card } from '@/components/card';
import { KairosMark } from '@/components/kairos-mark';
import { ScreenTitle } from '@/components/screen-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';

/**
 * Shared layout for the full-screen gates (sign-in, enrolment, lock, tool consent): the mark,
 * a headline with its key phrase marked, a line of context, then the form in a card.
 */
export function GateScreen({
  title,
  marked,
  kicker = 'Kairos',
  subtitle,
  children,
  footer = 'Private to you. Nobody else can sign up.',
}: {
  title: string;
  marked?: string;
  kicker?: string;
  subtitle: string;
  children: ReactNode;
  footer?: string | null;
}) {
  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.column}>
            <KairosMark size={56} />
            <View style={styles.header}>
              <ScreenTitle kicker={kicker} title={title} marked={marked} />
              <ThemedText themeColor="textSecondary">{subtitle}</ThemedText>
            </View>
            {children ? <Card style={styles.body}>{children}</Card> : null}
            {footer ? (
              <ThemedText type="caption" themeColor="textSecondary" style={styles.footer}>
                {footer}
              </ThemedText>
            ) : null}
          </View>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
  },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.six,
  },
  column: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.two,
  },
  body: {
    gap: Spacing.two,
  },
  footer: {
    textAlign: 'center',
  },
});
