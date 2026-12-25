import * as DocumentPicker from 'expo-document-picker';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { randomUuid } from '@/lib/uuid';
import {
  backupLists,
  type ImportPlan,
  type ImportRow,
  planImport,
  planSummary,
  readTickTickBackup,
  type TickTickBackup,
} from '@/lib/ticktick-import';
import { webOnly } from '@/lib/web-style';

type Stage =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'preview'; backup: TickTickBackup; fileName: string }
  | { kind: 'importing' }
  | { kind: 'done'; plan: ImportPlan; undone: boolean };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "Import from TickTick" in Settings (S-03, FR-019): pick a TickTick backup (.csv), choose which
 * lists come over, see what will be added and what stays behind, then import. Open tasks come
 * with their folders, lists, tags, dates, reminders, repeats, notes, checklists and subtasks,
 * saved as the owner's own (the AI never changes them); completed tasks and TickTick notes stay
 * behind. Tasks already in Kairos are skipped, so importing again adds only what is new. Undo
 * deletes everything this import added.
 */
export function TickTickImport({ startOpen = false }: { startOpen?: boolean }) {
  const theme = useTheme();
  const { folders, lists, tags, tasks, settings, importRows, remove, update, removeList, removeTag, removeFolder } = useTasks();
  const [open, setOpen] = useState(startOpen);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());

  const backup = stage.kind === 'preview' ? stage.backup : null;
  const listsInBackup = useMemo(() => (backup ? backupLists(backup, lists) : []), [backup, lists]);
  const plan = useMemo(
    () => (backup ? planImport(backup, { folders, lists, tags, tasks }, { skipLists: skip, timeZone: settings.timeZone }, randomUuid) : null),
    [backup, folders, lists, tags, tasks, skip, settings.timeZone],
  );

  async function choose() {
    setError(null);
    let picked: DocumentPicker.DocumentPickerResult;
    try {
      picked = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel', '.csv'],
        multiple: false,
        copyToCacheDirectory: true,
        base64: false,
      });
    } catch {
      return setError("Couldn't open the file picker. Try again.");
    }
    const asset = picked.canceled ? null : picked.assets?.[0];
    if (!asset) return;
    setStage({ kind: 'reading' });
    let text: string;
    try {
      text = asset.file ? await asset.file.text() : await (await fetch(asset.uri)).text();
    } catch {
      setStage({ kind: 'idle' });
      return setError("Couldn't read that file. Try again.");
    }
    const read = readTickTickBackup(text);
    if ('error' in read) {
      setStage({ kind: 'idle' });
      return setError(read.error);
    }
    setSkip(new Set(backupLists(read, lists).filter((l) => l.offByDefault).map((l) => l.name)));
    setStage({ kind: 'preview', backup: read, fileName: asset.name });
  }

  async function run() {
    if (!plan) return;
    setStage({ kind: 'importing' });
    try {
      await importRows(plan.rows);
      setStage({ kind: 'done', plan, undone: false });
    } catch {
      setStage({ kind: 'idle' });
      setError("Couldn't save the import on this device. Nothing was half-imported that you need to fix — try again.");
    }
  }

  async function undo(done: ImportPlan) {
    const of = (entity: ImportRow['entity']) => done.rows.filter((r) => r.entity === entity);
    try {
      // Edits to tasks imported before go back; new top-level tasks take their subtasks with them;
      // then the lists, tags and folders it added.
      for (const row of of('task')) if (row.update) await update(row.id, row.update.undo);
      for (const row of of('task')) if (!row.update && row.fields.parent_id === undefined) await remove(row.id);
      for (const row of of('list')) await removeList(row.id);
      for (const row of of('tag')) await removeTag(row.id);
      for (const row of of('folder')) await removeFolder(row.id);
      setStage({ kind: 'done', plan: done, undone: true });
    } catch {
      setError("Couldn't undo all of it on this device. Try again.");
    }
  }

  const toggle = (name: string) =>
    setSkip((was) => {
      const next = new Set(was);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <Pressable
        role="button"
        aria-expanded={open}
        onPress={() => setOpen((v) => !v)}
        style={[styles.head, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
        <View style={[styles.icon, { backgroundColor: theme.accentSoft }]}>
          <Icon name="download" size={16} color={theme.accent} />
        </View>
        <View style={styles.flex}>
          <ThemedText type="smallBold">Import from TickTick</ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">
            Lists, folders, tags and open tasks from a TickTick backup
          </ThemedText>
        </View>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} color={theme.textTertiary} />
      </Pressable>

      {open ? (
        <View style={styles.body}>
          {stage.kind === 'idle' || stage.kind === 'reading' ? (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                In TickTick, open Settings → Account → Backup & Restore and generate a backup: a .csv file. Pick it here. Open tasks come over with
                their lists, folders, tags, dates, reminders, repeats, notes, checklists and subtasks. Completed tasks and TickTick notes stay behind,
                and tasks already in Kairos are skipped, so you can import again later.
              </ThemedText>
              <Button
                label={stage.kind === 'reading' ? 'Reading…' : 'Choose backup file'}
                icon="download"
                variant="primary"
                busy={stage.kind === 'reading'}
                onPress={() => void choose()}
                style={styles.start}
              />
            </>
          ) : null}

          {stage.kind === 'preview' && plan ? (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                From <ThemedText type="smallBold">{stage.fileName}</ThemedText>. Untick a list to leave it in TickTick.
              </ThemedText>
              <View style={[styles.lists, { borderColor: theme.border }]} role="group" aria-label="Lists to import">
                {listsInBackup.map((l) => {
                  const on = !skip.has(l.name);
                  return (
                    <Pressable
                      key={l.name}
                      role="checkbox"
                      aria-checked={on}
                      accessibilityLabel={`${l.name}, ${plural(l.open, 'open task', 'open tasks')}`}
                      onPress={() => toggle(l.name)}
                      style={(state) => [
                        styles.listRow,
                        { borderBottomColor: theme.border },
                        (state as { hovered?: boolean }).hovered ? { backgroundColor: theme.backgroundSelected } : null,
                        webOnly<ViewStyle>({ cursor: 'pointer' }),
                      ]}>
                      <View style={[styles.check, { borderColor: on ? theme.accent : theme.textTertiary, backgroundColor: on ? theme.accent : 'transparent' }]}>
                        {on ? <Icon name="check" size={13} color={theme.onAccent} strokeWidth={3} /> : null}
                      </View>
                      <View style={styles.flex}>
                        <ThemedText type="smallBold" numberOfLines={1}>
                          {l.name}
                        </ThemedText>
                        <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                          {[l.folder ? `in ${l.folder}` : null, plural(l.open, 'open task', 'open tasks'), l.inKairos ? 'already in Kairos' : 'new list', l.offByDefault ? 'meetings come from screenshots' : null]
                            .filter(Boolean)
                            .join(' · ')}
                        </ThemedText>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
              <ThemedText type="small">
                Adds <ThemedText type="smallBold">{planSummary(plan)}</ThemedText>
                {plan.counts.repeating > 0 ? ` · ${plural(plan.counts.repeating, 'repeating task', 'repeating tasks')}` : ''}
                {plan.counts.withReminders > 0 ? ` · ${plan.counts.withReminders} with reminders` : ''}.
              </ThemedText>
              <Skipped plan={plan} />
              <View style={styles.actions}>
                <Button
                  label={plan.rows.length > 0 ? 'Import' : 'Nothing new to import'}
                  icon="check"
                  variant="primary"
                  disabled={plan.rows.length === 0}
                  onPress={() => void run()}
                />
                <Button label="Cancel" variant="ghost" onPress={() => setStage({ kind: 'idle' })} />
              </View>
            </>
          ) : null}

          {stage.kind === 'importing' ? (
            <ThemedText type="small" role="status">
              Importing…
            </ThemedText>
          ) : null}

          {stage.kind === 'done' ? (
            <>
              <ThemedText type="small" role="status">
                {stage.undone ? (
                  'Import undone: what it added is deleted.'
                ) : (
                  <>
                    Imported <ThemedText type="smallBold">{planSummary(stage.plan)}</ThemedText>. They sync now. Tasks without a TickTick priority get
                    one from the AI over the next minutes; dates, lists, tags and priorities from TickTick are yours and stay as they are.
                  </>
                )}
              </ThemedText>
              <View style={styles.actions}>
                {stage.undone ? (
                  <Button label="Import again" icon="download" variant="secondary" onPress={() => setStage({ kind: 'idle' })} />
                ) : (
                  <>
                    <Button label="See all tasks" icon="layers" variant="primary" role="link" onPress={() => router.navigate({ pathname: '/', params: { list: 'all' } })} />
                    <Button label="Undo import" icon="undo" variant="ghost" onPress={() => void undo(stage.plan)} />
                  </>
                )}
              </View>
            </>
          ) : null}

          {error ? (
            <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
              {error}
            </ThemedText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function Skipped({ plan }: { plan: ImportPlan }) {
  const s = plan.skipped;
  const parts = [
    s.alreadyInKairos ? `${plural(s.alreadyInKairos, 'task', 'tasks')} already in Kairos` : null,
    s.completed ? `${s.completed} completed` : null,
    s.notes ? plural(s.notes, 'TickTick note', 'TickTick notes') : null,
    s.inSkippedLists ? `${s.inSkippedLists} in unticked lists` : null,
  ].filter(Boolean);
  return (
    <>
      {parts.length > 0 ? (
        <ThemedText type="caption" themeColor="textSecondary">
          Stays behind: {parts.join(' · ')}.
        </ThemedText>
      ) : null}
      {s.repeatsDropped > 0 ? (
        <ThemedText type="caption" themeColor="warning">
          {plural(s.repeatsDropped, 'repeat', 'repeats')} Kairos can’t follow (like “2nd Tuesday”) come over without the repeat; each task’s notes say what it was.
        </ThemedText>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.three - 4,
    padding: Spacing.three,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
  },
  icon: {
    width: 32,
    height: 32,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: {
    flex: 1,
  },
  body: {
    gap: Spacing.three - 4,
  },
  start: {
    alignSelf: 'flex-start',
  },
  lists: {
    borderWidth: 1,
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    minHeight: 52,
    paddingHorizontal: Spacing.three - 4,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  check: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
