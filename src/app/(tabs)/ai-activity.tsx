import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { MeetingSuggestion } from '@/components/ai-suggestions';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { showActions, showUndo, UndoToast } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Backdrop } from '@/components/backdrop';
import { SectionHeader } from '@/components/section-header';
import { Pill } from '@/components/pill';
import { Icon, type IconName } from '@/components/icon';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import {
  agentBatch,
  agentSummary,
  type AiChange,
  appendedNotes,
  canUndo,
  describeValue,
  fieldLabel,
  isAgentGroup,
  isCreated,
  isMeetingSuggestion,
  pendingSuggestions,
  recentApplied,
  undoNote,
} from '@/lib/ai-changes';
import { noteLabel } from '@/lib/meeting-notes';
import { type AiLearning, fetchAiLearning, groupLabel } from '@/lib/ai-api';
import { fetchMerges, type MergeRecord, undoMerge } from '@/lib/merge-api';

const pct = (n: number) => `${Math.round(n * 100)}%`;

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/account');
}

function when(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

const STATUS_LABEL: Partial<Record<AiChange['status'], string>> = { undone: 'Undone' };

/** Every change the AI made (with Undo) and every suggestion waiting for one tap (FR-007, FR-008). */
export default function AiActivityScreen() {
  const theme = useTheme();
  const { tasks, taskHistory, lists, tags, aiChanges, taskById, subtasks, meetingNotes, undoAi, restore, acceptSuggestion, dismissSuggestion, sync } =
    useTasks();
  const undoable = (c: AiChange) => canUndo(c, taskById.get(c.rowId), subtasks(c.rowId).length > 0);
  const [note, setNote] = useState<string | null>(null);
  const [learning, setLearning] = useState<AiLearning | null>(null);
  // S-16: merges of the last 30 days, read online (not synced); refreshed with the log.
  const [merges, setMerges] = useState<MergeRecord[] | null>(null);
  const [mergeRefresh, setMergeRefresh] = useState(0);
  const [mergeNotes, setMergeNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    void fetchMerges().then((m) => {
      if (live && m) setMerges(m);
    });
    return () => {
      live = false;
    };
  }, [aiChanges.length, mergeRefresh]);

  const historyTitle = (id: string) => taskHistory.find((t) => t.id === id)?.title ?? 'a task';

  async function undoOneMerge(m: MergeRecord) {
    const refused = await undoMerge(m.id);
    if (refused) return setMergeNotes((n) => ({ ...n, [m.id]: refused }));
    await sync();
    setMergeRefresh((k) => k + 1);
    showActions(`Put “${historyTitle(m.mergedId)}” back`, []);
  }

  // Read when the screen opens and again after the log changes (an undo may move a bar on the
  // next sort, so this is only ever as fresh as the last sort).
  useEffect(() => {
    let live = true;
    void fetchAiLearning().then((l) => {
      if (live && l) setLearning(l);
    });
    return () => {
      live = false;
    };
  }, [aiChanges.length]);

  const suggestions = pendingSuggestions(aiChanges, tasks);
  const groups = recentApplied(aiChanges);
  const value = (c: AiChange, v: unknown) => describeValue(c.field, v, lists, tags);
  const titleOf = (c: AiChange) => taskById.get(c.rowId)?.title ?? 'A task no longer on this device';
  /**
   * A group's heading: the task; for tasks made from a meeting (S-12) "Created from …"; for the
   * steps of a breakdown (S-21: subtasks, not from a meeting) "Steps for …"; "Created by AI"
   * when neither the meeting note nor the step is on the device any more (a breakdown's steps
   * look like a meeting's from the log alone).
   */
  const headingOf = (group: AiChange[]) => {
    if (!group.some(isCreated)) return titleOf(group[0]);
    const made = taskById.get(group[0].rowId);
    if (made && !made.meetingNoteId && made.parentId) {
      return `Steps for “${taskById.get(made.parentId)?.title ?? 'a task'}”`;
    }
    const noteId = group[0].batchId ?? made?.meetingNoteId;
    const note = meetingNotes.find((n) => n.id === noteId);
    return note ? `Created from ${noteLabel(note, new Date())}` : 'Created by AI';
  };
  /** One logged change as a line: a created task by its title, a field as before → after. */
  const lineOf = (c: AiChange) =>
    isCreated(c)
      ? `Task: ${value(c, c.after)}`
      : `${fieldLabel(c.field)}: ${appendedNotes(c.field, c.before, c.after) ?? `${value(c, c.before)} → ${value(c, c.after)}`}`;
  /** A line of an AI tool's call (S-18): it spans tasks, so each line names its task. */
  const agentLineOf = (c: AiChange) => (isCreated(c) ? `Created ${value(c, c.after)}` : `${titleOf(c)} · ${lineOf(c)}`);
  /** Undo or why not, for one logged change. */
  const statusOf = (c: AiChange) => {
    if (undoable(c)) return null;
    const target = taskById.get(c.rowId);
    return STATUS_LABEL[c.status] ?? (isCreated(c) && (!target || target.deletedAt) ? 'Deleted' : 'Changed since');
  };
  const changeRow = (c: AiChange, text: string) => {
    const status = statusOf(c);
    return (
      <View key={c.id} style={styles.row}>
        <ThemedText type="small" style={styles.grow}>
          {text}
        </ThemedText>
        {status ? (
          <ThemedText type="small" themeColor="textSecondary">
            {status}
          </ThemedText>
        ) : (
          <Button label="Undo" size="sm" variant="ghost" icon="undo" accessibilityLabel={`Undo ${fieldLabel(c.field)}`} onPress={() => void undo([c.id])} />
        )}
      </View>
    );
  };

  async function undo(ids: string[]) {
    const { undone, changedSince, deletedTaskIds } = await undoAi(ids);
    // A deleted task (one the AI made from a meeting) can be put back.
    if (deletedTaskIds.length > 0) {
      const n = deletedTaskIds.length;
      showUndo(n === 1 ? `Deleted "${taskById.get(deletedTaskIds[0])?.title ?? 'the task'}"` : `Deleted ${n} tasks`, () => {
        for (const id of deletedTaskIds) void restore(id);
      });
    }
    setNote(undoNote(ids.length, undone.length, changedSince.length));
  }

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea}>
        <BackButton label="Back" onPress={goBack} />
        <View style={styles.header}>
          <ScreenTitle kicker="AI activity" title="Every AI change, undoable." marked="undoable." />
          <ThemedText type="small" themeColor="textSecondary">
            What the AI and your AI tools changed, and what the AI suggests. Undo puts a field back and keeps the AI away from it.
          </ThemedText>
        </View>

        {note ? (
          <ThemedText type="small" role="status" themeColor="textSecondary">
            {note}
          </ThemedText>
        ) : null}

        <ScrollView contentContainerStyle={styles.content}>
          <SectionHeader title="Suggestions" icon="sparkles" tone="accent" count={suggestions.length || undefined} />
          {suggestions.length === 0 ? (
            <QuietLine icon="check" text="Nothing waiting for you." />
          ) : (
            suggestions.map((c) => (
              <View key={c.id} style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                <Pressable role="link" onPress={() => router.push(`/task/${c.rowId}`)}>
                  <ThemedText type="smallBold">{titleOf(c)}</ThemedText>
                </Pressable>
                {isMeetingSuggestion(c) ? (
                  <MeetingSuggestion change={c} />
                ) : (
                  <>
                    <ThemedText type="small">
                      {fieldLabel(c.field)}: {value(c, c.before)} → {value(c, c.after)}
                      {c.confidence !== null ? ` (${Math.round(c.confidence * 100)}% sure)` : ''}
                    </ThemedText>
                    <View style={styles.row}>
                      <Button label="Accept" size="sm" variant="soft" icon="check" onPress={() => void acceptSuggestion(c.id)} />
                      <Button label="Dismiss" size="sm" variant="ghost" onPress={() => void dismissSuggestion(c.id)} />
                    </View>
                  </>
                )}
              </View>
            ))
          )}

          {merges && merges.length > 0 ? (
            <>
              <SectionHeader title="Merges" icon="layers" count={merges.length} style={styles.section} />
              {merges.map((m) => (
                <View key={m.id} style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                  <View style={styles.row}>
                    <Pressable role="link" style={styles.grow} onPress={() => router.push(`/task/${m.undoneAt ? m.mergedId : m.keptId}`)}>
                      <ThemedText type="small">
                        Merged “{historyTitle(m.mergedId)}” into “{historyTitle(m.keptId)}”
                      </ThemedText>
                    </Pressable>
                    <ThemedText type="small" themeColor="textSecondary">
                      {when(m.mergedAt)}
                    </ThemedText>
                  </View>
                  <View style={styles.row}>
                    {m.undoneAt || mergeNotes[m.id] ? (
                      <ThemedText type="small" themeColor="textSecondary">
                        {m.undoneAt ? 'Undone' : mergeNotes[m.id]}
                      </ThemedText>
                    ) : (
                      <Button label="Undo" size="sm" variant="ghost" icon="undo" accessibilityLabel={`Undo merging ${historyTitle(m.mergedId)}`} onPress={() => void undoOneMerge(m)} />
                    )}
                  </View>
                </View>
              ))}
            </>
          ) : null}

          <SectionHeader title="Recent changes" icon="activity" count={groups.length || undefined} style={styles.section} />
          {groups.length === 0 ? (
            <QuietLine icon="activity" text="The AI hasn’t changed anything yet." />
          ) : (
            groups.map((group) => {
              const open = group.filter(undoable);
              if (isAgentGroup(group)) {
                const batch = agentBatch(group);
                return (
                  <View key={batch.batchId} style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                    <View style={styles.row}>
                      <ThemedText type="smallBold" style={styles.grow}>
                        {batch.clientName} · {agentSummary(batch)}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {when(batch.createdAt)}
                      </ThemedText>
                    </View>
                    {group.map((c) => changeRow(c, agentLineOf(c)))}
                    {open.length > 1 ? (
                      <Button label={`Undo all ${open.length}`} icon="undo" size="sm" variant="soft" onPress={() => void undo(open.map((c) => c.id))} style={styles.undoAll} />
                    ) : null}
                  </View>
                );
              }
              return (
                <View key={group[0].batchId ?? group[0].id} style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                  <View style={styles.row}>
                    <Pressable role="link" style={styles.grow} onPress={() => router.push(`/task/${group[0].rowId}`)}>
                      <ThemedText type="smallBold">{headingOf(group)}</ThemedText>
                    </Pressable>
                    <ThemedText type="small" themeColor="textSecondary">
                      {when(group[0].createdAt)}
                    </ThemedText>
                  </View>
                  {group.map((c) => changeRow(c, lineOf(c)))}
                  {open.length > 1 ? (
                    <Button label={`Undo all ${open.length}`} icon="undo" size="sm" variant="soft" onPress={() => void undo(open.map((c) => c.id))} style={styles.undoAll} />
                  ) : null}
                </View>
              );
            })
          )}
          {learning ? (
            <>
              <SectionHeader title="How sure the AI must be" icon="sliders" style={styles.section} />
              <ThemedText type="small" themeColor="textSecondary">
                At or above the first number it applies a change on its own; from the second it
                suggests. Your undos raise the first; accepting suggestions lowers it.
              </ThemedText>
              <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                {learning.bars.map((b) => (
                  <View key={b.group} style={styles.row}>
                    <ThemedText type="small" style={styles.grow}>
                      {groupLabel(b.group)}
                    </ThemedText>
                    <View style={styles.bars} accessibilityLabel={`${groupLabel(b.group)}: applies at ${pct(b.autoAt)}, suggests from ${pct(b.suggestAt)}`}>
                      <Pill label={`Auto ${pct(b.autoAt)}`} tone="accent" />
                      <Pill label={`Ask ${pct(b.suggestAt)}`} />
                    </View>
                  </View>
                ))}
              </View>
              {learning.moves.map((m) => (
                <ThemedText key={m.id} type="small" themeColor="textSecondary">
                  {when(m.at)} · {groupLabel(m.group)} {pct(m.before)} → {pct(m.after)}: {m.reason}.
                </ThemedText>
              ))}
            </>
          ) : null}
        </ScrollView>
        <UndoToast />
      </SafeAreaView>
    </ThemedView>
  );
}

/** A one-line, low-key note under a section (nothing there yet). */
function QuietLine({ icon, text }: { icon: IconName; text: string }) {
  return (
    <View style={styles.quiet}>
      <Icon name={icon} size={16} color="textSecondary" />
      <ThemedText type="small" themeColor="textSecondary">
        {text}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  quiet: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.one,
  },
  bars: {
    flexDirection: 'row',
    gap: Spacing.one,
  },
  undoAll: {
    alignSelf: 'flex-start',
  },
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.four,
    gap: Spacing.three,
  },
  header: {
    gap: Spacing.half,
  },
  content: {
    gap: Spacing.two,
    paddingBottom: Spacing.four,
  },
  section: {
    marginTop: Spacing.three,
  },
  card: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: 18,
    borderWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  grow: {
    flex: 1,
  },
});
