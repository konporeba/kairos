import { router } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { KairosMark } from '@/components/kairos-mark';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, WideBreakpoint } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { toggleScheme } from '@/lib/appearance-store';
import { openPalette } from '@/lib/command-bus';
import { webOnly } from '@/lib/web-style';

/** The places, in rail order: route name, label, icon, and the routes that light it up. */
const PLACES: { name: string; label: string; icon: IconName; also?: string[]; phone?: boolean }[] = [
  { name: 'index', label: 'Tasks', icon: 'checkCircle', phone: true, also: ['folders'] },
  { name: 'plan', label: 'Plan', icon: 'sunrise', also: ['week-plan'] },
  { name: 'calendar', label: 'Calendar', icon: 'calendar', phone: true },
  { name: 'matrix', label: 'Matrix', icon: 'matrix', phone: true },
  { name: 'projects', label: 'Projects', icon: 'rocket', also: ['goals'] },
  { name: 'habits', label: 'Habits', icon: 'sprout', phone: true },
  { name: 'meeting-notes', label: 'Meetings', icon: 'users' },
  { name: 'weekly-review', label: 'Review', icon: 'clipboardList' },
  { name: 'reports', label: 'Reports', icon: 'chart' },
  { name: 'ai-activity', label: 'Activity', icon: 'activity' },
];


/**
 * The app's navigation, like TickTick's. On a phone: a bottom bar with Tasks, Calendar, Matrix
 * and Habits, plus Ask (the chat with tasks); the other places are in the Tasks drawer. On a
 * wide window: a slim icon rail with every place (Tasks, the AI day Plan, Calendar, Matrix,
 * Projects, Habits, Meetings, Review, Reports, AI activity, Ask), and search, the day/night
 * switch and Settings at the bottom. A place's sub-pages (a project, a goal, the week plan)
 * keep it lit.
 */
export function AppTabBar({ state, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const theme = useTheme();
  const shadows = useShadows();
  const scheme = useColorScheme();
  const wide = useWindowDimensions().width >= WideBreakpoint;

  const current = state.routes[state.index]?.name;
  const tabFor = (name: string) => {
    const route = state.routes.find((r) => r.name === name);
    if (!route) return null;
    const focused = route.name === current;
    return () => {
      const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
      if (!focused && !event.defaultPrevented) navigateToTab(route.key);
    };
  };
  const tabs = PLACES.filter((p) => wide || p.phone).flatMap((p) => {
    const onPress = tabFor(p.name);
    if (!onPress) return [];
    const focused = current === p.name || (current !== undefined && (p.also ?? []).includes(current));
    return [{ key: p.name, label: p.label, icon: p.icon, focused, onPress }];
  });
  const openSettings = tabFor('account') ?? (() => router.push('/account'));
  // The chat with tasks (S-17), inside the shell like the other places.
  const openChat = tabFor('chat') ?? (() => router.push('/chat'));

  if (wide) {
    return (
      <View
        role="navigation"
        style={[styles.rail, { backgroundColor: theme.backgroundElement, borderRightColor: theme.border, paddingTop: insets.top + Spacing.three }]}>
        <View style={styles.railMark}>
          <KairosMark size={28} />
        </View>
        <ScrollView style={styles.railScroll} contentContainerStyle={styles.railGroup} showsVerticalScrollIndicator={false}>
          <View role="tablist" style={styles.railGroup}>
            {tabs.map((t) => (
              <RailItem key={t.key} label={t.label} icon={t.icon} active={t.focused} onPress={t.onPress} role="tab" />
            ))}
            <RailItem label="Ask" icon="sparkles" onPress={openChat} active={current === 'chat'} role="tab" accent hint="Chat with your tasks" />
          </View>
        </ScrollView>
        <View style={[styles.railGroup, styles.railFooter]}>
          <RailItem label="Search" icon="search" onPress={openPalette} role="button" hint="Search or jump to (⌘K)" />
          <RailItem
            label={scheme === 'dark' ? 'Light' : 'Dark'}
            icon={scheme === 'dark' ? 'sun' : 'moon'}
            onPress={toggleScheme}
            role="button"
            hint="Until the next scheduled switch"
          />
          <RailItem label="Settings" icon="settings" active={current === 'account'} onPress={openSettings} role="tab" />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.barWrap, { backgroundColor: theme.backgroundElement, borderTopColor: theme.border, paddingBottom: Math.max(insets.bottom, Spacing.one) }]}>
      <View role="tablist" style={styles.bar}>
        {tabs.map((t) => (
          <BarItem key={t.key} label={t.label} icon={t.icon} active={t.focused} onPress={t.onPress} />
        ))}
        <Pressable
          role="link"
          accessibilityLabel="Ask Kairos"
          accessibilityHint="Chat with your tasks"
          onPress={openChat}
          style={({ pressed }) => [styles.barItem, pressed && styles.pressed]}>
          <View style={[styles.ask, { backgroundColor: theme.ink, boxShadow: shadows.card }]}>
            <Icon name="sparkles" size={17} color={theme.onInk} />
          </View>
          <ThemedText type="caption" style={[styles.barLabel, { color: theme.textSecondary }]}>
            Ask
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

function BarItem({ label, icon, active, onPress }: { label: string; icon: IconName; active: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="tab"
      aria-selected={active}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.barItem, pressed && styles.pressed]}>
      <Icon name={icon} size={22} color={active ? theme.accent : theme.textSecondary} strokeWidth={active ? 2.3 : 1.9} />
      <ThemedText type="caption" style={[styles.barLabel, { color: active ? theme.accent : theme.textSecondary }]}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

function RailItem({
  label,
  icon,
  active = false,
  accent = false,
  hint,
  onPress,
  role,
}: {
  label: string;
  icon: IconName;
  active?: boolean;
  accent?: boolean;
  hint?: string;
  onPress: () => void;
  role: 'tab' | 'link' | 'button';
}) {
  const theme = useTheme();
  return (
    <Pressable
      role={role}
      aria-selected={role === 'tab' ? active : undefined}
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={(state) => {
        const { hovered, pressed } = state as { pressed: boolean; hovered?: boolean };
        return [
          styles.railItem,
          active ? { backgroundColor: theme.accentSoft } : hovered ? { backgroundColor: theme.backgroundSelected } : null,
          pressed && styles.pressed,
          webOnly<ViewStyle>({ cursor: 'pointer', transitionProperty: 'background-color', transitionDuration: '140ms' }),
        ];
      }}>
      <Icon name={icon} size={21} color={active || accent ? theme.accent : theme.textSecondary} strokeWidth={active ? 2.3 : 2} />
      <ThemedText type="caption" numberOfLines={1} style={[styles.railLabel, { color: active ? theme.accent : theme.textSecondary }]}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  barWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    width: '100%',
    maxWidth: 560,
    height: 56,
    paddingHorizontal: Spacing.one,
  },
  barItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    height: '100%',
    ...webOnly<ViewStyle>({ cursor: 'pointer' }),
  },
  barLabel: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: 600,
  },
  ask: {
    width: 30,
    height: 24,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.75,
  },
  rail: {
    width: 76,
    height: '100%',
    alignItems: 'center',
    paddingBottom: Spacing.three,
    borderRightWidth: 1,
    gap: Spacing.two,
  },
  railMark: {
    paddingBottom: Spacing.one,
  },
  railScroll: {
    flexGrow: 0,
    flexShrink: 1,
    width: '100%',
  },
  railGroup: {
    gap: 2,
    alignItems: 'center',
  },
  railFooter: {
    marginTop: 'auto',
  },
  railItem: {
    width: 62,
    paddingVertical: 6,
    alignItems: 'center',
    gap: 2,
    borderRadius: Radius.md,
  },
  railLabel: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: 600,
  },
});
