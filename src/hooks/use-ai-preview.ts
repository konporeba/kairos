import { useEffect, useRef, useState } from 'react';

import { fetchPreview } from '@/lib/ai-api';
import { type AiPreview, createPreviewer, type PreviewRequest } from '@/lib/ai-preview';

/**
 * The AI's live guess for the capture being typed (debounced, previous call aborted, nothing
 * while offline). Null while there is nothing to show.
 */
export function useAiPreview(request: PreviewRequest | null, online: boolean): { preview: AiPreview | null; reset: () => void } {
  const [preview, setPreview] = useState<AiPreview | null>(null);
  const previewer = useRef<ReturnType<typeof createPreviewer> | null>(null);
  previewer.current ??= createPreviewer({ fetchPreview, onResult: setPreview });

  useEffect(() => {
    previewer.current?.update(request, online);
  }, [request, online]);

  useEffect(() => () => previewer.current?.reset(), []);

  return { preview, reset: () => previewer.current?.reset() };
}
