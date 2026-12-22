import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import type { TaskResearchState } from '@/hooks/use-research';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import {
  chooseResearchOption,
  isWebUrl,
  type NearbyOption,
  type ProductOption,
  RESEARCH_KINDS,
  type ResearchKind,
  type ResearchRun,
  runResearch,
  startResearch,
} from '@/lib/ai-api';
import {
  chosenOption,
  currentAndEarlier,
  failureMessage,
  hasFailed,
  isActive,
  isStalled,
  kindLabel,
  pickedDetail,
  placeFacts,
  priceLabel,
  researchedLabel,
  researchSuggested,
  whenLabel,
} from '@/lib/research';
import type { PendingTask } from '@/lib/tasks';

const QUERY_MAX = 300;

/** Opens a result's link in the browser; the app itself never acts on it. */
export async function openLink(url: string): Promise<boolean> {
  if (!isWebUrl(url)) return false;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

function TextLink({ label, onPress, a11y, disabled = false }: { label: string; onPress: () => void; a11y?: string; disabled?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable role="button" hitSlop={6} accessibilityLabel={a11y ?? label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <ThemedText type="small" themeColor={disabled ? 'textSecondary' : undefined} style={disabled ? undefined : { color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

type PickProps = { picked: boolean; onPick: () => void; onUnpick: () => void; busy: boolean };

function PickLinks({ picked, onPick, onUnpick, busy, name }: PickProps & { name: string }) {
  return picked ? (
    <>
      <ThemedText type="smallBold">✓ Picked</ThemedText>
      <TextLink label="Unpick" a11y={`Unpick ${name}`} onPress={onUnpick} disabled={busy} />
    </>
  ) : (
    <TextLink label="Pick" a11y={`Pick ${name}`} onPress={onPick} disabled={busy} />
  );
}

function PlaceCard({ option, onOpen, ...pick }: { option: NearbyOption; onOpen: (url: string) => void } & PickProps) {
  const theme = useTheme();
  const facts = placeFacts(option);
  return (
    <View style={[styles.card, { borderColor: pick.picked ? theme.accent : theme.background }]}>
      <ThemedText type="smallBold">{option.name}</ThemedText>
      {facts ? (
        <ThemedText type="small" themeColor="textSecondary">
          {facts}
        </ThemedText>
      ) : null}
      <ThemedText type="small">{option.reason}</ThemedText>
      {option.phone ? (
        <ThemedText type="small" selectable>
          ☎ {option.phone}
        </ThemedText>
      ) : null}
      {option.address ? (
        <ThemedText type="small" themeColor="textSecondary" selectable>
          {option.address}
        </ThemedText>
      ) : null}
      <View style={styles.row}>
        <TextLink label="Open ↗" a11y={`Open ${option.name} in the browser`} onPress={() => onOpen(option.url)} />
        <PickLinks {...pick} name={option.name} />
      </View>
    </View>
  );
}

function ProductCard({ option, onOpen, ...pick }: { option: ProductOption; onOpen: (url: string) => void } & PickProps) {
  const theme = useTheme();
  return (
    <View style={[styles.card, { borderColor: pick.picked ? theme.accent : theme.background }]}>
      <ThemedText type="smallBold">{option.name}</ThemedText>
      <ThemedText type="small">
        {priceLabel(option.price, option.currency)} at {option.shop}
      </ThemedText>
      {option.otherShops.length > 0 ? (
        <View style={styles.row}>
          <ThemedText type="small" themeColor="textSecondary">
            Also:
          </ThemedText>
          {option.otherShops.map((s) => (
            <TextLink
              key={s.url}
              label={`${s.shop} ${priceLabel(s.price, option.currency)}`}
              a11y={`Open ${s.shop} in the browser`}
              onPress={() => onOpen(s.url)}
            />
          ))}
        </View>
      ) : null}
      {option.reviewSummary ? (
        <ThemedText type="small" themeColor="textSecondary">
          {option.reviewSummary}
        </ThemedText>
      ) : null}
      <ThemedText type="small">{option.reason}</ThemedText>
      <View style={styles.row}>
        <TextLink label="Open ↗" a11y={`Open ${option.name} at ${option.shop} in the browser`} onPress={() => onOpen(option.url)} />
        <PickLinks {...pick} name={option.name} />
      </View>
    </View>
  );
}

/** One run's results: the cards (or write-up), its shortfall note and when it was researched. */
function RunResults({
  run,
  now,
  onOpen,
  onChoose,
  busy,
}: {
  run: ResearchRun;
  now: Date;
  onOpen: (url: string) => void;
  onChoose: (run: ResearchRun, index: number | null) => void;
  busy: boolean;
}) {
  const result = run.result;
  if (!result) return null;
  const pickProps = (index: number) => ({
    picked: run.chosenIndex === index,
    onPick: () => onChoose(run, index),
    onUnpick: () => onChoose(run, null),
    busy,
  });
  return (
    <View style={styles.results}>
      {result.summary ? <ThemedText type="small">{result.summary}</ThemedText> : null}
      {result.kind === 'nearby'
        ? result.options.map((o) => <PlaceCard key={o.index} option={o} onOpen={onOpen} {...pickProps(o.index)} />)
        : null}
      {result.kind === 'products'
        ? result.options.map((o) => <ProductCard key={o.index} option={o} onOpen={onOpen} {...pickProps(o.index)} />)
        : null}
      {result.kind === 'topic' ? (
        <>
          <ThemedText type="small" selectable>
            {result.writeUp}
          </ThemedText>
          {result.sources.length > 0 ? (
            <View style={styles.sources}>
              <ThemedText type="smallBold">Sources</ThemedText>
              {result.sources.map((s) => (
                <TextLink key={s.url} label={`${s.title} ↗`} a11y={`Open ${s.title} in the browser`} onPress={() => onOpen(s.url)} />
              ))}
            </View>
          ) : null}
        </>
      ) : null}
      {result.shortfall ? (
        <ThemedText type="small" themeColor="textSecondary">
          {result.shortfall}
        </ThemedText>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        {kindLabel(run.kind)} · {researchedLabel(run, now)}
      </ThemedText>
    </View>
  );
}

/**
 * Research on a task (S-28 + S-29, FR-036/FR-037): the owner starts a run (Nearby, Products or
 * Topic, with an optional hint); a backend job researches the web and the results appear here
 * without leaving the screen. Picking a place or product pins it on the task; a re-run keeps
 * the previous set under Earlier results. The app only shows options: links open in the
 * browser, and the owner books, orders or calls themselves. Needs a connection.
 */
export function TaskResearch({ task, research }: { task: PendingTask; research: TaskResearchState }) {
  const theme = useTheme();
  const now = useNow();
  const { settings, syncState, update } = useTasks();
  const { runs, unreadable, reload } = research;
  const [form, setForm] = useState<{ kind: ResearchKind; query: string } | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const offline = syncState === 'offline';
  const { current, earlier } = currentAndEarlier(runs ?? []);
  const active = isActive(current);
  const picked = chosenOption(runs ?? []);
  const needsHome = form?.kind === 'nearby' && !settings.homeArea;
  // S-28: the AI's suggestion, only before any run (runs loaded) and while no form is open.
  const hint = runs !== null && runs.length === 0 && !form ? researchSuggested(task) : null;

  /** Ends the suggestion for good: Dismiss, or research started (rows cannot see runs). */
  async function settleHint() {
    if (task.researchHint == null || task.researchDismissedAt != null) return;
    try {
      await update(task.id, { research_dismissed_at: new Date().toISOString() });
    } catch {
      // Stored on the device first; a failure here only leaves the marker showing.
    }
  }

  async function start(kind: ResearchKind, query: string | null) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const runId = await startResearch(task.id, kind, query ?? undefined);
      setForm(null);
      void settleHint();
      await reload();
      // Fire and forget: the result is read by polling; the sweep finishes it if this call drops.
      void runResearch(runId).then(reload);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Couldn't start research. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function choose(run: ResearchRun, index: number | null) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await chooseResearchOption(run.id, index);
      await reload();
    } catch {
      setProblem("Couldn't save your pick. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function open(url: string) {
    if (!(await openLink(url))) setProblem("Couldn't open that link.");
  }

  const openForm = (kind: ResearchKind) => {
    setProblem(null);
    setForm({ kind, query: '' });
  };

  const startControls = offline ? (
    <ThemedText type="small" themeColor="textSecondary">
      Research needs a connection
    </ThemedText>
  ) : form ? (
    <View style={styles.form}>
      <View role="radiogroup" aria-label="What to research" style={choiceStyles.choices}>
        {RESEARCH_KINDS.map((kind) => (
          <Choice key={kind} label={kindLabel(kind)} selected={form.kind === kind} onPress={() => setForm({ ...form, kind })} />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {form.kind === 'nearby'
          ? settings.homeArea
            ? `Top 3 places or services within ${settings.researchRadiusKm} km of ${settings.homeArea}.`
            : 'Nearby research looks around your home area.'
          : form.kind === 'products'
            ? 'Top 5 models, each with its best-priced shop and others.'
            : 'A short write-up with its sources.'}
      </ThemedText>
      {needsHome ? (
        <TextLink label="Set your home area in Account" onPress={() => router.push('/account')} />
      ) : null}
      <ThemedTextInput
        value={form.query}
        onChangeText={(query) => setForm({ ...form, query })}
        placeholder="What to look for (optional)"
        accessibilityLabel="What to look for"
        maxLength={QUERY_MAX}
      />
      <View style={styles.row}>
        <ActionButton label="Start research" onPress={() => void start(form.kind, form.query)} disabled={busy || needsHome} />
        <TextLink label="Cancel" onPress={() => setForm(null)} a11y="Cancel research" />
      </View>
    </View>
  ) : null;

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Research">
      <ThemedText type="smallBold">Research</ThemedText>

      {runs === null && unreadable ? (
        <ThemedText type="small" themeColor="textSecondary">
          Couldn&apos;t load research results.
        </ThemedText>
      ) : null}

      {hint && !offline ? (
        <View style={styles.row} role="status">
          <ThemedText type="small">Research this? ({kindLabel(hint)})</ThemedText>
          <TextLink label="Research" a11y={`Research this task: ${kindLabel(hint)}`} onPress={() => openForm(hint)} />
          <TextLink label="Dismiss" a11y="Dismiss the research suggestion" onPress={() => void settleHint()} />
        </View>
      ) : null}

      {current && active ? (
        <View style={styles.results} role="status">
          <ThemedText type="small">Researching… ({kindLabel(current.kind)})</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {isStalled(current, now)
              ? 'Research is taking longer than usual. Check back later.'
              : 'Results appear here, usually within 2 minutes. You can leave this screen.'}
          </ThemedText>
        </View>
      ) : null}

      {current && !active && hasFailed(current) ? (
        <View style={styles.results}>
          <ThemedText type="small" role="alert">
            {failureMessage(current)}
          </ThemedText>
          {offline ? null : (
            <TextLink label="Retry" a11y="Retry research" onPress={() => void start(current.kind, current.query)} disabled={busy} />
          )}
        </View>
      ) : null}

      {current && !active && !hasFailed(current) ? (
        <RunResults run={current} now={now} onOpen={(u) => void open(u)} onChoose={(r, i) => void choose(r, i)} busy={busy} />
      ) : null}

      {picked && picked.run !== current && picked.run !== earlier ? (
        <ThemedText type="small" themeColor="textSecondary">
          Your pick, {picked.option.name}, is from an older research run.
        </ThemedText>
      ) : null}

      {active ? null : form ? startControls : offline ? (
        startControls
      ) : runs === null && !unreadable ? null : (
        <TextLink
          label={current ? 'Research again' : 'Research this task'}
          a11y={current ? 'Research this task again' : 'Research this task'}
          onPress={() => openForm(current?.kind ?? 'nearby')}
        />
      )}

      {earlier ? (
        <View style={styles.results}>
          <TextLink
            label={`${showEarlier ? '▾' : '▸'} Earlier results (${whenLabel(earlier.finishedAt ?? earlier.createdAt, now)})`}
            a11y={showEarlier ? 'Hide earlier results' : 'Show earlier results'}
            onPress={() => setShowEarlier(!showEarlier)}
          />
          {showEarlier ? (
            <RunResults run={earlier} now={now} onOpen={(u) => void open(u)} onChoose={(r, i) => void choose(r, i)} busy={busy} />
          ) : null}
        </View>
      ) : null}

      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
    </View>
  );
}

/** "Chosen: <name> · <price or contact> · Open", near the top of the task. */
export function ResearchChoice({ research }: { research: TaskResearchState }) {
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const picked = chosenOption(research.runs ?? []);
  if (!picked) return null;
  const { option } = picked;
  const detail = pickedDetail(option);
  return (
    <View style={[styles.chosen, { borderColor: theme.accent }]} accessibilityLabel={`Chosen: ${option.name}`}>
      <ThemedText type="small" selectable>
        <ThemedText type="smallBold">Chosen: </ThemedText>
        {option.name}
        {detail ? ` · ${detail}` : ''}
      </ThemedText>
      <TextLink label="Open ↗" a11y={`Open ${option.name} in the browser`} onPress={() => void openLink(option.url).then((ok) => setFailed(!ok))} />
      {failed ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          Couldn&apos;t open that link.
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
  form: {
    gap: Spacing.two,
  },
  results: {
    gap: Spacing.two,
  },
  card: {
    gap: Spacing.one,
    padding: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
  sources: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
  chosen: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.two,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
});
