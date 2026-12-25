import { useState, useSyncExternalStore } from 'react';
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { currentPeek, setPeek, subscribePeek } from '@/components/open-task';
import { TaskDetail } from '@/components/task-detail';
import { Radius } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { popoverPosition } from '@/lib/pointer';

const closePeek = () => setPeek(null);

/**
 * TickTick's task popover on a wide window: the task floats over the screen it was opened
 * from, beside the click, with the whole task page inside. Escape or a click outside closes it.
 */
const PEEK_WIDTH = 560;

/** The floating task window, rendered once in the signed-in root. */
export function TaskPeekHost() {
  const current = useSyncExternalStore(subscribePeek, currentPeek, () => null);
  if (!current) return null;
  return <TaskPeek key={current.id} id={current.id} focus={current.focus} breakdown={current.breakdown} at={current.at} />;
}

function TaskPeek({ id, focus, breakdown, at }: { id: string; focus?: 'time'; breakdown?: boolean; at: { x: number; y: number } | null }) {
  const theme = useTheme();
  const shadows = useShadows();
  const win = useWindowDimensions();
  const [anchor] = useState(at);
  const height = Math.min(win.height - 32, 820);
  const width = Math.min(PEEK_WIDTH, win.width - 32);
  const place = anchor
    ? popoverPosition(anchor, { width, height }, win, 16)
    : { left: Math.max(16, win.width - width - 32), top: Math.max(16, (win.height - height) / 2) };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={closePeek}>
      <View style={styles.root}>
        <Pressable accessibilityLabel="Close the task" onPress={closePeek} style={[StyleSheet.absoluteFill, { backgroundColor: theme.scrim, opacity: 0.35 }]} />
        <View
          role="dialog"
          aria-modal
          aria-label="Task"
          style={[styles.panel, { left: place.left, top: place.top, width, height, backgroundColor: theme.background, borderColor: theme.border, boxShadow: shadows.raised }]}>
          <TaskDetail
            id={id}
            embedded
            focusTimeSpent={focus === 'time'}
            breakdown={breakdown}
            onClose={closePeek}
            onOpen={(next) => setPeek({ id: next, at: anchor })}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  panel: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: Radius.xl,
    overflow: 'hidden',
  },
});
