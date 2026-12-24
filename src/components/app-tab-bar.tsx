import { router } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { IconButton } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
import { KairosMark } from '@/components/kairos-mark';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, WideBreakpoint } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { toggleScheme } from '@/lib/appearance-store';
import { openPalette } from '@/lib/command-bus';
import { shortcutLabel } from '@/lib/command-palette';
import { isWaiting } from '@/lib/waiting';
import { webOnly } from '@/lib/web-style';

const TAB_ICON: Record<string, IconName> = { index: 'sun', list: 'list', views: 'grid' };

type Extra = { label: string; icon: IconName; href: string; count?: number };

/** Opens the chat with tasks (S-17); a pushed screen, so a task's own chat can use it too. */
function openChat() {
  router.push('/chat');
}

/**
 * The app's navigation. On a phone: a floating dock with Today, Lists and Views, plus Ask
 * (the chat). On a wide window: a sidebar that also lists the other places (Waiting,
 * Projects, Habits, Reports, Weekly review, AI activity), the day/night switch and Account.
 */
export function AppTabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const theme = useTheme();
  const shadows = useShadows();
  const scheme = useColorScheme();
  const { width } = useWindowDimensions();
  const wide = width >= WideBreakpoint;
  const { tasks } = useTasks();
  const waiting = tasks.filter((t) => t.completedAt === null && isWaiting(t)).length;

  const tabs = state.routes.map((route, index) => {
    const focused = index === state.index;
    const { options } = descriptors[route.key];
    const label = typeof options.title === 'string' ? options.title : route.name;
    const onPress = () => {
      const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
      if (!focused && !event.defaultPrevented) navigateToTab(route.key);
    };
    return { key: route.key, label, icon: TAB_ICON[route.name] ?? 'dot', focused, onPress };
  });

  if (wide) {
    const more: Extra[] = [
      { label: 'Waiting for', icon: 'hourglass', href: '/waiting', count: waiting || undefined },
      { label: 'Projects', icon: 'briefcase', href: '/projects' },
      { label: 'Habits', icon: 'sprout', href: '/habits' },
      { label: 'Meeting notes', icon: 'notes', href: '/meeting-notes' },
      { label: 'Reports', icon: 'chart', href: '/reports' },
      { label: 'Weekly review', icon: 'undo', href: '/weekly-review' },
      { label: 'AI activity', icon: 'activity', href: '/ai-activity' },
    ];
    return (
      <View
        role="navigation"
        style={[
          styles.sidebar,
          { backgroundColor: theme.backgroundElement, borderRightColor: theme.border, paddingTop: insets.top + Spacing.four },
        ]}>
        <View style={styles.brand}>
          <KairosMark size={30} />
          <ThemedText type="headline" style={styles.wordmark}>
            Kairos
          </ThemedText>
        </View>
        <SearchButton />
        <View role="tablist" style={styles.sideGroup}>
          {tabs.map((t) => (
            <SideItem key={t.key} label={t.label} icon={t.icon} active={t.focused} onPress={t.onPress} role="tab" />
          ))}
          <SideItem label="Ask Kairos" icon="sparkles" onPress={openChat} role="link" accent />
        </View>
        <ThemedText type="kicker" themeColor="textTertiary" style={styles.sideKicker}>
          More
        </ThemedText>
        <View style={styles.sideGroup}>
          {more.map((m) => (
            <SideItem key={m.href} label={m.label} icon={m.icon} count={m.count} onPress={() => router.push(m.href as never)} role="link" />
          ))}
        </View>
        <View style={styles.sideFooter}>
          <View style={styles.flex}>
            <SideItem label="Account" icon="user" onPress={() => router.push('/account')} role="link" />
          </View>
          <IconButton
            icon={scheme === 'dark' ? 'sun' : 'moon'}
            variant="outline"
            size="sm"
            accessibilityLabel={scheme === 'dark' ? 'Switch to light' : 'Switch to dark'}
            accessibilityHint="Until the next scheduled switch"
            onPress={toggleScheme}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.dockWrap, { paddingBottom: Math.max(insets.bottom, Spacing.two) }]}>
      <View
        role="tablist"
        style={[
          styles.dock,
          {
            backgroundColor: theme.backgroundElement,
            borderColor: theme.border,
            boxShadow: shadows.raised,
          },
        ]}>
        {tabs.map((t) => (
          <DockItem key={t.key} label={t.label} icon={t.icon} active={t.focused} onPress={t.onPress} />
        ))}
        <Pressable
          role="link"
          accessibilityLabel="Ask Kairos"
          accessibilityHint="Chat with your tasks"
          onPress={openChat}
          style={({ pressed }) => [styles.ask, { backgroundColor: theme.ink }, pressed && styles.pressed]}>
          <Icon name="sparkles" size={18} color={theme.onInk} />
          <ThemedText type="smallBold" style={{ color: theme.onInk }}>
            Ask
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

/** Opens the command palette; shows its shortcut. */
function SearchButton() {
  const theme = useTheme();
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent;
  return (
    <Pressable
      role="button"
      accessibilityLabel="Search or jump to"
      accessibilityHint="Opens the command palette"
      onPress={openPalette}
      style={(state) => [
        styles.search,
        { backgroundColor: theme.background, borderColor: theme.border },
        (state as { hovered?: boolean }).hovered ? { borderColor: theme.textTertiary } : null,
        webOnly<ViewStyle>({ cursor: 'pointer', transition: 'border-color 120ms ease' }),
      ]}>
      <Icon name="search" size={16} color="textSecondary" />
      <ThemedText type="small" themeColor="textSecondary" style={styles.flex} numberOfLines={1}>
        Search or jump to…
      </ThemedText>
      <View style={[styles.kbd, { borderColor: theme.border }]}>
        <ThemedText type="mono" themeColor="textSecondary" style={styles.kbdText}>
          {shortcutLabel('K', platform)}
        </ThemedText>
      </View>
    </Pressable>
  );
}

function DockItem({ label, icon, active, onPress }: { label: string; icon: IconName; active: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="tab"
      aria-selected={active}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.dockItem, pressed && styles.pressed]}>
      <View style={[styles.dockIcon, active ? { backgroundColor: theme.accentSoft } : null]}>
        <Icon name={icon} size={20} color={active ? theme.accent : theme.textSecondary} strokeWidth={active ? 2.3 : 2} />
      </View>
      <ThemedText type="caption" style={[styles.dockLabel, { color: active ? theme.accent : theme.textSecondary }]}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

function SideItem({
  label,
  icon,
  active = false,
  accent = false,
  count,
  onPress,
  role,
}: {
  label: string;
  icon: IconName;
  active?: boolean;
  accent?: boolean;
  count?: number;
  onPress: () => void;
  role: 'tab' | 'link';
}) {
  const theme = useTheme();
  return (
    <Pressable
      role={role}
      aria-selected={role === 'tab' ? active : undefined}
      onPress={onPress}
      style={(state) => {
        const { hovered, pressed } = state as { pressed: boolean; hovered?: boolean };
        return [
          styles.sideItem,
          active ? { backgroundColor: theme.accentSoft } : hovered ? { backgroundColor: theme.backgroundSelected } : null,
          pressed && styles.pressed,
        ];
      }}>
      <Icon name={icon} size={18} color={active || accent ? theme.accent : theme.textSecondary} />
      <ThemedText type="smallBold" style={[styles.sideLabel, { color: active ? theme.accent : theme.text }]}>
        {label}
      </ThemedText>
      {count ? (
        <ThemedText type="mono" themeColor="textSecondary">
          {count}
        </ThemedText>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  dockWrap: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.one,
  },
  dock: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    width: '100%',
    maxWidth: 520,
    height: 64,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.xl + 4,
    borderWidth: 1,
    gap: Spacing.one,
  },
  dockItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    height: '100%',
    ...webOnly<ViewStyle>({ cursor: 'pointer' }),
  },
  dockIcon: {
    width: 44,
    height: 28,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    ...webOnly<ViewStyle>({ transitionProperty: 'background-color', transitionDuration: '180ms' }),
  },
  dockLabel: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: 600,
  },
  ask: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 46,
    paddingHorizontal: Spacing.three,
    marginLeft: Spacing.one,
    borderRadius: Radius.pill,
    ...webOnly<ViewStyle>({ cursor: 'pointer' }),
  },
  pressed: {
    opacity: 0.8,
    transform: [{ scale: 0.96 }],
  },
  sidebar: {
    width: 252,
    height: '100%',
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.four,
    borderRightWidth: 1,
    gap: Spacing.two,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    height: 40,
    paddingHorizontal: Spacing.three,
    marginBottom: Spacing.three,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  kbd: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: 1,
  },
  kbdText: {
    fontSize: 11,
    lineHeight: 16,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.two,
    paddingBottom: Spacing.three,
  },
  wordmark: {
    fontSize: 20,
    letterSpacing: -0.6,
  },
  sideGroup: {
    gap: 2,
  },
  sideKicker: {
    paddingHorizontal: Spacing.two + 2,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.one,
  },
  sideItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 4,
    height: 40,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.md,
    ...webOnly<ViewStyle>({ cursor: 'pointer', transitionProperty: 'background-color', transitionDuration: '140ms' }),
  },
  sideLabel: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  sideFooter: {
    marginTop: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
