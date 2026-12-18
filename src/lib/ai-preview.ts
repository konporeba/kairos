// The live AI preview under the capture bar (S-04 phase 4): while the owner types, Jev's guess
// at the list, tags and priority shows as chips. Pure logic here (debounce, abort, the chip
// list, and what a removed chip means at save); src/hooks/use-ai-preview.ts wires it to React.
// Saving never waits for a preview, and no preview is never a problem.
import type { ParsedCapture } from '@/lib/capture-parser';

export type PreviewKind = 'applied' | 'suggested';

/** The ai-preview function's answer. */
export type AiPreview = {
  list?: { id: string | null; confidence: number; kind: PreviewKind };
  tags: { id: string; probability: number; kind: PreviewKind }[];
  important?: { value: boolean; confidence: number; kind: PreviewKind };
  urgent?: { value: boolean; confidence: number; kind: PreviewKind };
};

/** What the preview is asked about: the capture as parsed, minus what the owner already chose. */
export type PreviewRequest = { title: string; rawInput: string; dueDate: string | null; ownerSet: string[] };

export const PREVIEW_DEBOUNCE_MS = 600;
export const PREVIEW_MIN_CHARS = 3;

/** The request for a parsed capture, or null when it is too short to guess from. */
export function previewRequest(parsed: ParsedCapture | null, into: { listId: string | null; tagIds: string[] }): PreviewRequest | null {
  if (!parsed || parsed.title.trim().length < PREVIEW_MIN_CHARS) return null;
  const ownerSet: string[] = [];
  if (parsed.listId !== null || into.listId !== null) ownerSet.push('list_id');
  if (parsed.tags.length > 0 || into.tagIds.length > 0) ownerSet.push('tag_ids');
  if (parsed.important !== null) ownerSet.push('important');
  if (parsed.urgent !== null) ownerSet.push('urgent');
  return { title: parsed.title.trim(), rawInput: parsed.rawInput, dueDate: parsed.dueDate, ownerSet };
}

const keyOf = (r: PreviewRequest) => JSON.stringify([r.title, r.dueDate, r.ownerSet]);

/**
 * Debounces preview requests: one call PREVIEW_DEBOUNCE_MS after the last change, the call in
 * flight aborted when the text changes again, nothing sent when the text is unchanged or the
 * device is offline. `onResult` gets the preview for the current text, or null (cleared).
 */
export function createPreviewer({
  fetchPreview,
  onResult,
  delayMs = PREVIEW_DEBOUNCE_MS,
}: {
  fetchPreview: (request: PreviewRequest, signal: AbortSignal) => Promise<AiPreview | null>;
  onResult: (preview: AiPreview | null) => void;
  delayMs?: number;
}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: AbortController | null = null;
  let shownKey: string | null = null;
  let wantedKey: string | null = null;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    inFlight?.abort();
    inFlight = null;
  };

  return {
    update(request: PreviewRequest | null, online: boolean) {
      const key = request && online ? keyOf(request) : null;
      if (key === wantedKey) return; // unchanged: keep what is shown or on its way
      wantedKey = key;
      cancel();
      if (key === null || request === null) {
        if (shownKey !== null) {
          shownKey = null;
          onResult(null);
        }
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        const controller = new AbortController();
        inFlight = controller;
        void fetchPreview(request, controller.signal)
          .catch(() => null)
          .then((preview) => {
            if (controller.signal.aborted || wantedKey !== key) return;
            inFlight = null;
            shownKey = key;
            onResult(preview);
          });
      }, delayMs);
    },
    /** Forget everything (after a save, or when the bar goes away). */
    reset() {
      cancel();
      wantedKey = null;
      if (shownKey !== null) {
        shownKey = null;
        onResult(null);
      }
    },
  };
}

export type PreviewChip =
  | { key: string; field: 'list_id'; id: string; kind: PreviewKind; confidence: number }
  | { key: string; field: 'tag_ids'; id: string; kind: PreviewKind; confidence: number }
  | { key: string; field: 'important' | 'urgent'; kind: PreviewKind; confidence: number };

/** The chips to show, minus the ones the owner removed and anything the text itself now sets. */
export function previewChips(preview: AiPreview | null, removed: string[], request: PreviewRequest | null): PreviewChip[] {
  if (!preview || !request) return [];
  const chips: PreviewChip[] = [];
  const owner = new Set(request.ownerSet);
  if (preview.list?.id && !owner.has('list_id')) {
    chips.push({ key: `list:${preview.list.id}`, field: 'list_id', id: preview.list.id, kind: preview.list.kind, confidence: preview.list.confidence });
  }
  if (!owner.has('tag_ids')) {
    for (const t of preview.tags) chips.push({ key: `tag:${t.id}`, field: 'tag_ids', id: t.id, kind: t.kind, confidence: t.probability });
  }
  for (const field of ['important', 'urgent'] as const) {
    const a = preview[field];
    if (a?.value && !owner.has(field)) chips.push({ key: field, field, kind: a.kind, confidence: a.confidence });
  }
  return chips.filter((c) => !removed.includes(c.key));
}

/** Values the owner chose by removing chips, saved with the capture so the AI leaves them alone. */
export type Declined = { list_id?: null; tag_ids?: string[]; important?: null; urgent?: null };

/**
 * What removed chips mean at save: a removed list or priority chip keeps the field empty as
 * the owner's choice; removing any tag chip makes the tags the owner's choice — the tag chips
 * still showing (which the owner looked at and kept), so the removed ones are never added.
 */
export function declinedFields(preview: AiPreview | null, removed: string[], request: PreviewRequest | null): Declined {
  if (!preview || !request || removed.length === 0) return {};
  const all = previewChips(preview, [], request);
  const out: Declined = {};
  for (const chip of all) {
    if (!removed.includes(chip.key)) continue;
    if (chip.field === 'list_id') out.list_id = null;
    else if (chip.field === 'important') out.important = null;
    else if (chip.field === 'urgent') out.urgent = null;
    else out.tag_ids = all.filter((c) => c.field === 'tag_ids' && !removed.includes(c.key)).map((c) => (c as { id: string }).id);
  }
  return out;
}
