import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showActions, showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { fetchBreakdown, saveBreakdown } from '@/lib/ai-api';
import { isCreated } from '@/lib/ai-changes';
import { addStep, fromAi, MAX_SAVED_STEPS, moveStep, type Proposal, removeStep, rename, setDate, toSave } from '@/lib/breakdown';
import { dayLabel } from '@/lib/calendar-import';
import { parseCapture } from '@/lib/capture-parser';
import { isStuck } from '@/lib/postponements';
import { keepFields } from '@/lib/stuck';
import type { PendingTask } from '@/lib/tasks';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * "Break down with AI" (S-21, FR-009): Claude proposes next steps for the task, the owner
 * edits them (rename, reorder, remove, add, change the first step's date) and saves them as
 * subtasks — siblings when the task is itself a subtask. The AI's steps are logged as one AI
 * batch; one Undo removes those not worked on since. When the AI can't help, the editor opens
 * empty and the owner's own steps save as theirs. Needs a connection; a failed save keeps the
 * text. Saving decides a stuck task (the prompt stays away until it is postponed again).
 */
export function TaskBreakdown({ task, onClose }: { task: PendingTask; onClose: () => void }) {
  const theme = useTheme();
  const { postponements, update, sync, undoAi, remove, restore, currentAiChanges, currentTask } = useTasks();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dating, setDating] = useState<{ key: string; phrase: string } | null>(null);

  useEffect(() => {
    let live = true;
    void fetchBreakdown(task.id).then((ai) => {
      if (!live) return;
      setProposal(fromAi(ai, task.dueDate));
      if (!ai) setNote("Couldn't get a proposal — add the steps yourself.");
      else if (ai.steps.length === 0) setNote('The AI had no steps for this — add them yourself.');
    });
    return () => {
      live = false;
    };
    // Asked once per opening; a later edit of the task doesn't ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id]);

  async function save() {
    if (!proposal || saving) return;
    const steps = toSave(proposal);
    if (steps.length === 0) return setProblem('Add at least one step.');
    setSaving(true);
    let ids: string[];
    try {
      ids = await saveBreakdown(task.id, steps, proposal.model);
    } catch {
      setProblem("Couldn't save. Check the connection and try again.");
      setSaving(false);
      return;
    }
    // Saved on the server: close now, so a retry can never save the steps twice. The stuck
    // decision is a separate local write; if it fails only the stuck prompt stays.
    let decided = true;
    if (isStuck(task, postponements)) {
      try {
        await update(task.id, keepFields(new Date()));
      } catch {
        decided = false;
      }
    }
    void sync();
    const byAi = proposal.model !== null;
    showUndo(
      `Added ${plural(ids.length, 'step')}${decided ? '' : " — couldn't mark the task decided; choose Keep as is"}`,
      () => void undo(ids, byAi),
    );
    onClose();
  }

  /**
   * Removes the saved steps: through the AI log for the AI's (those worked on since stay),
   * directly for the owner's. Steps not on the device yet (the sync failed) can't be removed
   * here: the owner is told to try again from AI activity.
   */
  async function undo(ids: string[], byAi: boolean) {
    await sync();
    let removed: string[];
    let missing: number;
    if (byAi) {
      const wanted = new Set(ids);
      const changes = currentAiChanges().filter((c) => isCreated(c) && wanted.has(c.rowId));
      missing = ids.length - new Set(changes.map((c) => c.rowId)).size;
      removed = changes.length > 0 ? (await undoAi(changes.map((c) => c.id))).deletedTaskIds : [];
    } else {
      const here = ids.filter((id) => currentTask(id));
      missing = ids.length - here.length;
      for (const id of here) await remove(id);
      removed = here;
    }
    const later = missing > 0 ? ` Couldn't undo ${plural(missing, 'step')} yet — try again from AI activity when online.` : '';
    if (removed.length > 0) {
      showUndo(`Removed ${plural(removed.length, 'step')}.${later}`, () => removed.forEach((id) => void restore(id)));
    } else if (later) {
      showActions(later.trim(), [{ label: 'Try again', run: () => void undo(ids, byAi) }]);
    }
  }

  function applyDate() {
    if (!proposal || !dating) return;
    const date = dating.phrase.trim() ? parseCapture(dating.phrase, new Date(), ['time', 'priority']).dueDate : null;
    if (!date) return setProblem("Couldn't understand that date — try fri, 20 dec or in 3 days.");
    setProposal(setDate(proposal, dating.key, date));
    setDating(null);
    setProblem(null);
  }

  const link = (label: string, onPress: () => void, a11y: string, disabled = false) => (
    <Pressable role="button" hitSlop={6} accessibilityLabel={a11y} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <ThemedText type="small" themeColor={disabled ? 'textSecondary' : undefined} style={disabled ? undefined : { color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Break down">
      <ThemedText type="smallBold">{task.parentId ? 'Break down — steps go beside this subtask' : 'Break down into steps'}</ThemedText>
      {!proposal ? (
        <ThemedText type="small" themeColor="textSecondary">
          Asking the AI…
        </ThemedText>
      ) : (
        <>
          {note ? (
            <ThemedText type="small" themeColor="textSecondary">
              {note}
            </ThemedText>
          ) : null}
          {proposal.steps.map((s, i) => (
            <View key={s.key} style={styles.step}>
              <ThemedTextInput
                value={s.title}
                onChangeText={(title) => setProposal(rename(proposal, s.key, title))}
                placeholder="A step — e.g. call the service"
                accessibilityLabel={`Step ${i + 1}`}
                autoCapitalize="sentences"
                maxLength={500}
              />
              <View style={styles.row}>
                {s.dueDate ? (
                  <>
                    <ThemedText type="small" themeColor="textSecondary">
                      Due {dayLabel(s.dueDate)}
                    </ThemedText>
                    {link('No date', () => setProposal(setDate(proposal, s.key, null)), `No date for step ${i + 1}`)}
                  </>
                ) : (
                  link('Add a date', () => setDating({ key: s.key, phrase: '' }), `Add a date to step ${i + 1}`)
                )}
                {link('↑', () => setProposal(moveStep(proposal, s.key, -1)), `Move step ${i + 1} up`, i === 0)}
                {link('↓', () => setProposal(moveStep(proposal, s.key, 1)), `Move step ${i + 1} down`, i === proposal.steps.length - 1)}
                {link('Remove', () => setProposal(removeStep(proposal, s.key)), `Remove step ${i + 1}`)}
              </View>
              {dating?.key === s.key ? (
                <View style={styles.row}>
                  <ThemedTextInput
                    value={dating.phrase}
                    onChangeText={(phrase) => setDating({ key: s.key, phrase })}
                    onSubmitEditing={applyDate}
                    placeholder="fri, 20 dec, in 3 days"
                    accessibilityLabel={`Date for step ${i + 1}`}
                    style={styles.input}
                  />
                  {link('Set', applyDate, `Set the date of step ${i + 1}`)}
                  {link('Cancel', () => setDating(null), 'Cancel the date')}
                </View>
              ) : null}
            </View>
          ))}
          {link('+ Add a step', () => setProposal(addStep(proposal)), 'Add a step', proposal.steps.length >= MAX_SAVED_STEPS)}
          <View style={styles.row}>
            <ActionButton label="Save steps" onPress={() => void save()} disabled={saving} />
            {link('Cancel', onClose, 'Cancel the breakdown')}
          </View>
        </>
      )}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.two,
  },
  step: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
  input: {
    flex: 1,
    minWidth: 160,
    paddingVertical: Spacing.one,
  },
});
