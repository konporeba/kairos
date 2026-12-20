import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { keepTimeZone, keptTimeZone } from '@/lib/device-prefs';
import { timeZoneOf } from '@/lib/settings';

function deviceZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}

function city(zone: string): string {
  return zone.split('/').pop()?.replace(/_/g, ' ') ?? zone;
}

/**
 * When this device is in another time zone than the one reminders and the roll-over use
 * (S-10), offers to switch. "Keep" is remembered on this device for that zone.
 */
export function TimeZonePrompt() {
  const theme = useTheme();
  const { settings, loaded, setHours } = useTasks();
  const [hidden, setHidden] = useState(false);
  const here = deviceZone();
  if (!loaded || hidden || !here || timeZoneOf(here) !== here || here === settings.timeZone || keptTimeZone() === here) return null;

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="small">
        You&apos;re in {here}. Use {city(here)} time for reminders and the overdue roll-over? Kairos uses{' '}
        {city(settings.timeZone)} time now.
      </ThemedText>
      <View style={styles.row}>
        <Pressable
          role="button"
          onPress={() => {
            setHidden(true);
            void setHours({ time_zone: here });
          }}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Use {city(here)} time
          </ThemedText>
        </Pressable>
        <Pressable
          role="button"
          onPress={() => {
            keepTimeZone(here);
            setHidden(true);
          }}>
          <ThemedText type="small" themeColor="textSecondary">
            Keep {city(settings.timeZone)} time
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
