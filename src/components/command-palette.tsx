import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';

import { openTask } from '@/components/open-task';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Radius, Spacing, type ThemeColor } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { toggleScheme } from '@/lib/appearance-store';
import { requestCapture, subscribePalette, typingIn } from '@/lib/command-bus';
import { matchesQuery, matchRank, moveActive, shortcutLabel } from '@/lib/command-palette';
import { searchTasks } from '@/lib/search';
import { formatDay } from '@/lib/tasks';
import { webOnly } from '@/lib/web-style';

type Section = 'Tasks' | 'Go to' | 'Lists, projects and tags' | 'Actions';

type Item = {
  id: string;
  section: Section;
  label: string;
  hint?: string;
  icon: IconName;
  tone?: ThemeColor;
  /** Extra words it is found by. */
  keywords?: string;
  /** A key shown at the right ("N"). */
  key?: string;
  run: () => void;
};

const go = (href: string) => () => router.navigate(href as never);

const PLACES: Omit<Item, 'section'>[] = [
  { id: 'go-today', label: 'Today', icon: 'sun', keywords: 'home tasks', run: go('/?list=today') },
  { id: 'go-plan', label: 'Day plan', icon: 'sparkles', keywords: 'plan approve timeline wrap up', run: go('/plan') },
  { id: 'go-week', label: 'Next 7 days', icon: 'calendar', keywords: 'week upcoming', run: go('/?list=week') },
  { id: 'go-inbox', label: 'Inbox', icon: 'inbox', run: go('/?list=inbox') },
  { id: 'go-all', label: 'All tasks', icon: 'layers', keywords: 'lists', run: go('/?list=all') },
  { id: 'go-calendar', label: 'Calendar', icon: 'calendar', keywords: 'day week blocks', run: go('/calendar') },
  { id: 'go-week-plan', label: 'Plan next 7 days', icon: 'calendar', keywords: 'week plan approve', run: go('/week-plan') },
  { id: 'go-matrix', label: 'Eisenhower matrix', icon: 'matrix', keywords: 'priority quadrants', run: go('/matrix') },
  { id: 'go-habits', label: 'Habits', icon: 'sprout', keywords: 'streaks', run: go('/habits') },
  { id: 'go-chat', label: 'Ask Kairos', icon: 'sparkles', tone: 'accent', keywords: 'chat ai', run: go('/chat') },
  { id: 'go-waiting', label: 'Waiting for', icon: 'hourglass', keywords: 'delegated follow up', run: go('/?list=waiting') },
  { id: 'go-projects', label: 'Projects and goals', icon: 'briefcase', run: go('/projects') },
  { id: 'go-meetings', label: 'Meeting notes', icon: 'notes', keywords: 'wispr', run: go('/meeting-notes') },
  { id: 'go-reports', label: 'Reports', icon: 'chart', keywords: 'stats numbers', run: go('/reports') },
  { id: 'go-review', label: 'Weekly review', icon: 'undo', run: go('/weekly-review') },
  { id: 'go-ai', label: 'AI activity', icon: 'activity', keywords: 'undo changes log', run: go('/ai-activity') },
  { id: 'go-import', label: 'Import from TickTick', icon: 'download', keywords: 'backup csv transfer', run: go('/account?import=1') },
  { id: 'go-account', label: 'Settings', icon: 'sliders', keywords: 'account appearance theme notifications work hours', run: go('/account') },
];

function newTask(text: string | null) {
  // The capture bar in front takes it; otherwise the Tasks tab opens and its capture bar does.
  if (!requestCapture(text)) router.navigate('/');
}

/**
 * The command palette (web): ⌘K or Ctrl K anywhere, "/" when not typing. Finds tasks, places,
 * lists, projects and tags, and runs quick actions; typed text can become a task (through the
 * capture bar, so its preview and the usual save-first path apply) or a question for Kairos.
 * Also owns the single-key shortcuts: "n" puts the cursor in the capture bar.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);

  useEffect(() => subscribePalette(() => setOpen(true)), []);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      if (e.key === '/') {
        e.preventDefault();
        setOpen(true);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        newTask(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (Platform.OS !== 'web') return null;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      {open ? <Palette onClose={() => setOpen(false)} /> : null}
    </Modal>
  );
}

function Palette({ onClose }: { onClose: () => void }) {
  const theme = useTheme();
  const shadows = useShadows();
  const scheme = useColorScheme();
  const now = useNow();
  const { tasks, tags, lists, projects } = useTasks();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent;

  const items = useMemo(() => {
    const q = query.trim();
    const out: Item[] = [];
    if (q) {
      const { open, completed } = searchTasks(tasks, q, { tags, lists, now });
      for (const hit of [...open.slice(0, 6), ...completed.slice(0, 2)]) {
        const t = hit.task;
        out.push({
          id: `task-${t.id}`,
          section: 'Tasks',
          label: t.title,
          hint: t.completedAt ? 'Done' : t.dueDate ? formatDay(t.dueDate, t.dueTime ?? null, now) : undefined,
          icon: t.completedAt ? 'checkCircle' : 'circle',
          tone: t.completedAt ? 'accent' : undefined,
          run: () => openTask(t.id),
        });
      }
    }
    const places = PLACES.filter((p) => matchesQuery(`${p.label} ${p.keywords ?? ''}`, q)).sort(
      (a, b) => matchRank(b.label, q) - matchRank(a.label, q),
    );
    out.push(...places.slice(0, q ? 5 : PLACES.length).map((p) => ({ ...p, section: 'Go to' as const })));
    if (q) {
      const named: Item[] = [
        ...lists
          .filter((l) => l.deletedAt === null && matchesQuery(l.name, q))
          .map((l) => ({ id: `list-${l.id}`, section: 'Lists, projects and tags' as const, label: l.name, hint: 'List', icon: 'list' as const, run: go(`/?list=list:${l.id}`) })),
        ...projects
          .filter((p) => p.deletedAt === null && matchesQuery(p.name, q))
          .map((p) => ({ id: `project-${p.id}`, section: 'Lists, projects and tags' as const, label: p.name, hint: 'Project', icon: 'briefcase' as const, run: go(`/projects/${p.id}`) })),
        ...tags
          .filter((t) => t.deletedAt === null && matchesQuery(t.name, q))
          .map((t) => ({ id: `tag-${t.id}`, section: 'Lists, projects and tags' as const, label: `#${t.name}`, hint: 'Tag', icon: 'hash' as const, run: go(`/?list=tag:${t.id}`) })),
      ];
      out.push(...named.slice(0, 5));
      out.push(
        { id: 'add', section: 'Actions', label: `Add “${q}” as a task`, icon: 'plus', tone: 'accent', run: () => newTask(q) },
        { id: 'ask', section: 'Actions', label: `Ask Kairos: “${q}”`, icon: 'sparkles', tone: 'accent', run: () => router.push({ pathname: '/chat', params: { q } }) },
      );
    } else {
      out.unshift(
        { id: 'new', section: 'Actions', label: 'New task', icon: 'plus', tone: 'accent', key: 'N', run: () => newTask(null) },
        { id: 'week', section: 'Actions', label: 'Plan the next 7 days', icon: 'calendar', run: go('/week-plan') },
        { id: 'paste', section: 'Actions', label: 'Paste meeting notes', icon: 'notes', run: go('/meeting-notes/new') },
        {
          id: 'theme',
          section: 'Actions',
          label: scheme === 'dark' ? 'Switch to light' : 'Switch to dark',
          hint: 'Until the next switch',
          icon: scheme === 'dark' ? 'sun' : 'moon',
          run: toggleScheme,
        },
      );
    }
    return out;
  }, [query, tasks, tags, lists, projects, now, scheme]);

  const current = items.length === 0 ? -1 : Math.min(active, items.length - 1);

  const run = useCallback(
    (item: Item | undefined) => {
      if (!item) return;
      onClose();
      // After the modal closes, so focus and navigation land on the screen.
      setTimeout(item.run, 0);
    },
    [onClose],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((a) => moveActive(Math.min(a, items.length - 1), items.length, e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        run(items[current]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [items, current, run, onClose]);

  useEffect(() => {
    const id = items[current]?.id;
    if (id && typeof document !== 'undefined') document.getElementById(`palette-${id}`)?.scrollIntoView({ block: 'nearest' });
  }, [items, current]);

  let lastSection: Section | null = null;
  return (
    <View style={styles.overlay}>
      <Pressable
        accessibilityLabel="Close"
        onPress={onClose}
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.scrim }, webOnly<ViewStyle>({ backdropFilter: 'blur(6px)', cursor: 'default' })]}
      />
      <View
        role="dialog"
        aria-modal
        aria-label="Command palette"
        style={[styles.panel, { backgroundColor: theme.backgroundElement, borderColor: theme.border, boxShadow: shadows.raised }]}>
        <View style={[styles.inputRow, { borderBottomColor: theme.border }]}>
          <Icon name="search" size={18} color="textSecondary" />
          <ThemedTextInput
            bare
            autoFocus
            value={query}
            onChangeText={(t) => {
              setQuery(t);
              setActive(0);
            }}
            placeholder="Search tasks, jump to a screen, or type a new task…"
            aria-label="Search or type a command"
            style={styles.input}
          />
          <Kbd label="esc" />
        </View>
        <ScrollView style={styles.results} contentContainerStyle={styles.resultsContent} keyboardShouldPersistTaps="handled">
          {items.length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.none}>
              Nothing found.
            </ThemedText>
          ) : (
            items.map((item, i) => {
              const head = item.section !== lastSection ? item.section : null;
              lastSection = item.section;
              const on = i === current;
              return (
                <View key={item.id}>
                  {head ? (
                    <ThemedText type="kicker" themeColor="textTertiary" style={styles.section}>
                      {head}
                    </ThemedText>
                  ) : null}
                  <Pressable
                    nativeID={`palette-${item.id}`}
                    role="option"
                    aria-selected={on}
                    onPress={() => run(item)}
                    onHoverIn={() => setActive(i)}
                    style={[styles.item, on ? { backgroundColor: theme.backgroundSelected } : null, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
                    <View style={[styles.itemIcon, { backgroundColor: on ? theme.backgroundElement : theme.backgroundSelected }]}>
                      <Icon name={item.icon} size={16} color={item.tone ?? (on ? 'text' : 'textSecondary')} />
                    </View>
                    <ThemedText numberOfLines={1} style={styles.itemLabel}>
                      {item.label}
                    </ThemedText>
                    {item.hint ? (
                      <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                        {item.hint}
                      </ThemedText>
                    ) : null}
                    {item.key ? <Kbd label={item.key} /> : null}
                    {on ? <Icon name="arrowRight" size={14} color="textSecondary" /> : null}
                  </Pressable>
                </View>
              );
            })
          )}
        </ScrollView>
        <View style={[styles.footer, { borderTopColor: theme.border }]}>
          <Hint keys={['↑', '↓']} text="move" />
          <Hint keys={['↵']} text="open" />
          <Hint keys={[shortcutLabel('K', platform)]} text="toggle" />
          <Hint keys={['N']} text="new task" />
        </View>
      </View>
    </View>
  );
}

function Kbd({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.kbd, { borderColor: theme.border, backgroundColor: theme.background }]}>
      <ThemedText type="mono" themeColor="textSecondary" style={styles.kbdText}>
        {label}
      </ThemedText>
    </View>
  );
}

function Hint({ keys, text }: { keys: string[]; text: string }) {
  return (
    <View style={styles.hint}>
      {keys.map((k) => (
        <Kbd key={k} label={k} />
      ))}
      <ThemedText type="caption" themeColor="textSecondary">
        {text}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    paddingTop: '12%',
  },
  panel: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '72%',
    borderRadius: Radius.xl,
    borderWidth: 1,
    overflow: 'hidden',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.two,
    borderBottomWidth: 1,
  },
  input: {
    flex: 1,
    fontSize: 17,
    minHeight: 40,
  },
  results: {
    flexGrow: 0,
  },
  resultsContent: {
    padding: Spacing.two,
  },
  none: {
    padding: Spacing.three,
  },
  section: {
    paddingHorizontal: Spacing.two,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.one,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
  },
  itemIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemLabel: {
    flex: 1,
  },
  kbd: {
    minWidth: 22,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
  },
  kbdText: {
    fontSize: 11,
    lineHeight: 16,
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.two,
    borderTopWidth: 1,
  },
  hint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
});
