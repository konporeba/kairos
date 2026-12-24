import { useState } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Button } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { TimeInput } from '@/components/time-input';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAppearance, useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { type AppearanceMode, nextSwitchAt, scheduleLabel } from '@/lib/appearance';
import { setAppearance } from '@/lib/appearance-store';
import { typedTime } from '@/lib/settings';
import { webOnly } from '@/lib/web-style';

const MODES: { mode: AppearanceMode; label: string; icon: IconName; hint: string }[] = [
  { mode: 'auto', label: 'Auto', icon: 'sunrise', hint: 'Light by day, dark in the evening' },
  { mode: 'light', label: 'Light', icon: 'sun', hint: 'Always light' },
  { mode: 'dark', label: 'Dark', icon: 'moon', hint: 'Always dark' },
  { mode: 'system', label: 'Device', icon: 'grid', hint: "Follows this device's setting" },
];

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });

/** A tiny screen in one scheme (or split in two for Auto), as the mode tile's picture. */
function Preview({ mode }: { mode: AppearanceMode }) {
  const half = (scheme: 'light' | 'dark', style?: ViewStyle) => {
    const c = Colors[scheme];
    return (
      <View style={[styles.previewHalf, { backgroundColor: c.background }, style]}>
        <View style={[styles.previewCard, { backgroundColor: c.backgroundElement, borderColor: c.border }]}>
          <View style={[styles.previewLine, { backgroundColor: c.text, width: '70%' }]} />
          <View style={[styles.previewLine, { backgroundColor: c.marker, width: '45%', height: 5 }]} />
          <View style={[styles.previewDot, { backgroundColor: c.accent }]} />
        </View>
      </View>
    );
  };
  if (mode === 'light' || mode === 'dark') return <View style={styles.preview}>{half(mode)}</View>;
  return (
    <View style={[styles.preview, styles.split]}>
      {half('light')}
      {half('dark')}
    </View>
  );
}

/**
 * Account → Appearance: Auto (light from 07:00, dark from 19:00 by default), always light, always
 * dark, or the device's own setting. Kept on this device only, like the other device choices.
 */
export function AppearanceSettings() {
  const theme = useTheme();
  const scheme = useColorScheme();
  const prefs = useAppearance();
  const [day, setDay] = useState(prefs.dayStart);
  const [night, setNight] = useState(prefs.nightStart);
  const [problem, setProblem] = useState<string | null>(null);
  const now = new Date();
  const override = prefs.override && Date.parse(prefs.override.until) > now.getTime() ? prefs.override : null;
  const next = nextSwitchAt(prefs, now);

  function choose(mode: AppearanceMode) {
    setAppearance({ ...prefs, mode, override: null });
  }

  function saveTimes() {
    const d = typedTime(day);
    const n = typedTime(night);
    if (!d || !n) return setProblem('Type times like 07:00 and 19:00.');
    if (d === n) return setProblem('Light and dark need different start times.');
    setProblem(null);
    setDay(d);
    setNight(n);
    if (d !== prefs.dayStart || n !== prefs.nightStart) setAppearance({ ...prefs, dayStart: d, nightStart: n, override: null });
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <View style={styles.tiles} role="radiogroup" accessibilityLabel="Appearance">
        {MODES.map((m) => {
          const on = prefs.mode === m.mode;
          return (
            <Pressable
              key={m.mode}
              role="radio"
              aria-checked={on}
              accessibilityLabel={`${m.label}: ${m.hint}`}
              onPress={() => choose(m.mode)}
              style={(state) => [
                styles.tile,
                {
                  borderColor: on ? theme.accent : theme.border,
                  backgroundColor: on ? theme.accentSoft : (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent',
                  transform: [{ scale: state.pressed ? 0.97 : 1 }],
                },
                webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 140ms ease, border-color 140ms ease, transform 120ms ease' }),
              ]}>
              <Preview mode={m.mode} />
              <View style={styles.tileLabel}>
                <Icon name={on ? 'checkCircle' : m.icon} size={14} color={on ? theme.accent : theme.textSecondary} />
                <ThemedText type="smallBold" style={{ color: on ? theme.accent : theme.text }}>
                  {m.label}
                </ThemedText>
              </View>
            </Pressable>
          );
        })}
      </View>

      <ThemedText type="small" themeColor="textSecondary">
        {prefs.mode === 'auto'
          ? scheduleLabel(prefs)
          : MODES.find((m) => m.mode === prefs.mode)?.hint}
        {' · now '}
        {scheme}
        {next && !override ? ` until ${clock.format(next)}` : ''}
      </ThemedText>

      {override ? (
        <View style={[styles.override, { backgroundColor: theme.backgroundSelected }]}>
          <Icon name={override.scheme === 'dark' ? 'moon' : 'sun'} size={15} color={theme.textSecondary} />
          <ThemedText type="small" style={styles.flex}>
            Switched to {override.scheme} until {clock.format(new Date(override.until))}
          </ThemedText>
          <Button label="Back to schedule" size="sm" variant="ghost" onPress={() => setAppearance({ ...prefs, override: null })} />
        </View>
      ) : null}

      {prefs.mode === 'auto' ? (
        <View style={styles.times}>
          <View style={styles.time}>
            <View style={styles.timeLabel}>
              <Icon name="sunrise" size={14} color={theme.q3} />
              <ThemedText type="caption" themeColor="textSecondary">
                Light from
              </ThemedText>
            </View>
            <TimeInput value={day} onChangeText={setDay} onBlur={saveTimes} onSubmitEditing={saveTimes} accessibilityLabel="Light from" placeholder="07:00" />
          </View>
          <View style={styles.time}>
            <View style={styles.timeLabel}>
              <Icon name="sunset" size={14} color={theme.q2} />
              <ThemedText type="caption" themeColor="textSecondary">
                Dark from
              </ThemedText>
            </View>
            <TimeInput value={night} onChangeText={setNight} onBlur={saveTimes} onSubmitEditing={saveTimes} accessibilityLabel="Dark from" placeholder="19:00" />
          </View>
        </View>
      ) : null}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
      <ThemedText type="caption" themeColor="textTertiary">
        The sun and moon button flips it until the next switch. Kept on this device.
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.three - 4,
    padding: Spacing.three,
  },
  flex: {
    flex: 1,
  },
  tiles: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  tile: {
    flex: 1,
    gap: Spacing.two,
    padding: 6,
    paddingBottom: Spacing.two,
    borderRadius: Radius.md + 2,
    borderWidth: 1.5,
  },
  tileLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  preview: {
    height: 58,
    borderRadius: Radius.sm,
    overflow: 'hidden',
  },
  split: {
    flexDirection: 'row',
  },
  previewHalf: {
    flex: 1,
    padding: 6,
    justifyContent: 'flex-end',
  },
  previewCard: {
    gap: 4,
    padding: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  previewLine: {
    height: 4,
    borderRadius: 2,
  },
  previewDot: {
    position: 'absolute',
    right: 5,
    top: 5,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  override: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: Spacing.three - 4,
    borderRadius: Radius.md,
  },
  times: {
    flexDirection: 'row',
    gap: Spacing.three - 4,
  },
  time: {
    flex: 1,
    gap: Spacing.one,
  },
  timeLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
});
