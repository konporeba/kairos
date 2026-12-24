import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { NoticeCard } from '@/components/notice-card';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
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
  const { settings, loaded, setHours } = useTasks();
  const [hidden, setHidden] = useState(false);
  const here = deviceZone();
  if (!loaded || hidden || !here || timeZoneOf(here) !== here || here === settings.timeZone || keptTimeZone() === here) return null;

  return (
    <NoticeCard
      icon="globe"
      tone="q2"
      title={`You're in ${city(here)}`}
      body={`Use ${city(here)} time for reminders and the overdue roll-over? Kairos uses ${city(settings.timeZone)} time now.`}>
      <View style={styles.row}>
        <Button
          label={`Use ${city(here)} time`}
          size="sm"
          variant="primary"
          onPress={() => {
            setHidden(true);
            void setHours({ time_zone: here });
          }}
        />
        <Button
          label={`Keep ${city(settings.timeZone)}`}
          size="sm"
          variant="ghost"
          onPress={() => {
            keepTimeZone(here);
            setHidden(true);
          }}
        />
      </View>
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
