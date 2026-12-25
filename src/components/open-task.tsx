import { router } from 'expo-router';
import { createContext, useContext } from 'react';
import { Dimensions, Platform } from 'react-native';

import { WideBreakpoint } from '@/constants/theme';
import { lastPointer } from '@/lib/pointer';

/**
 * How a task opens when its row is tapped. The Tasks tab on a wide screen shows it in a pane
 * beside the list (TickTick's three columns) through this context.
 */
export const OpenTaskContext = createContext<((id: string) => void) | null>(null);

export type Peek = { id: string; focus?: 'time'; breakdown?: boolean; at: { x: number; y: number } | null };

// The task open in the floating window (wide web), shared by every screen (task-peek.tsx shows it).
let peek: Peek | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const subscribePeek = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const currentPeek = () => peek;

/** Shows `next` in the floating window, or closes it with null. */
export function setPeek(next: Peek | null) {
  peek = next;
  emit();
}

/**
 * Opens a task. On a wide window (web) it floats over the current screen beside the click,
 * like TickTick's task popover, so the calendar, matrix or list stays in view; on a phone it
 * opens the task page.
 */
export function openTask(id: string, opts: { focus?: 'time'; breakdown?: boolean } = {}) {
  if (Platform.OS === 'web' && Dimensions.get('window').width >= WideBreakpoint) {
    setPeek({ id, ...opts, at: peek?.at ?? lastPointer() });
    return;
  }
  router.push({ pathname: '/task/[id]', params: { id, ...(opts.focus ? { focus: opts.focus } : {}), ...(opts.breakdown ? { breakdown: '1' } : {}) } });
}

export function useOpenTask(): (id: string) => void {
  const open = useContext(OpenTaskContext);
  return open ?? openTask;
}
