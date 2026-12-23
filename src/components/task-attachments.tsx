import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useAttachments } from '@/hooks/use-attachments';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { signedUrl } from '@/lib/attachment-api';
import type { PickedAsset } from '@/lib/attachment-prepare';
import {
  ATTACHMENT_TYPES,
  ATTACHMENTS_PER_TASK,
  attachmentKind,
  canAddAttachment,
  formatBytes,
  queuedLabel,
  type TaskAttachment,
} from '@/lib/attachments';
import { openLater } from '@/lib/open-later';
import { pickPhoto } from '@/lib/pick-photo';

const OPEN_OFFLINE = 'Opening a file needs a connection.';

function Link({ label, onPress, disabled = false, a11y }: { label: string; onPress: () => void; disabled?: boolean; a11y?: string }) {
  const theme = useTheme();
  return (
    <Pressable role="button" hitSlop={6} accessibilityLabel={a11y ?? label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <ThemedText type="small" themeColor={disabled ? 'textSecondary' : undefined} style={disabled ? undefined : { color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

/** A full-size photo inside the app, from its short-lived link. */
function PhotoViewer({ photo, onClose }: { photo: { url: string; name: string } | null; onClose: () => void }) {
  const theme = useTheme();
  return (
    <Modal visible={photo !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewer}>
        <View style={styles.viewerBar}>
          <ThemedText type="small" style={styles.viewerText} numberOfLines={1}>
            {photo?.name}
          </ThemedText>
          <Pressable role="button" hitSlop={8} onPress={onClose} accessibilityLabel="Close photo">
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              Close
            </ThemedText>
          </Pressable>
        </View>
        {photo ? <Image source={{ uri: photo.url }} style={styles.photo} resizeMode="contain" accessibilityLabel={photo.name} /> : null}
        {photo ? (
          <Pressable role="link" onPress={() => void openLater().go(photo.url)}>
            <ThemedText type="small" style={[styles.viewerText, { color: theme.accent }]}>
              Open full size
            </ThemedText>
          </Pressable>
        ) : null}
      </View>
    </Modal>
  );
}

/**
 * "Attachments" on the task screen (S-15): photos (compressed on the device) and documents, each
 * with its kind, name and size. A file added offline waits on the device and uploads when back
 * online. Opening needs a connection and makes a 10-minute link only then; Remove has Undo.
 */
export function TaskAttachments({ taskId }: { taskId: string }) {
  const theme = useTheme();
  const { syncState } = useTasks();
  const { attachments, queued, attach, readPhoto, remove, restore, retry, discard } = useAttachments(taskId);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(null);
  const offline = syncState === 'offline';
  const full = !canAddAttachment(attachments.length, queued.length);

  async function add(pick: () => Promise<PickedAsset | null>, apply: (asset: PickedAsset) => Promise<string | null> = attach) {
    setMessage(null);
    let asset: PickedAsset | null;
    try {
      asset = await pick();
    } catch {
      return setMessage("Couldn't open the picker. Try again.");
    }
    if (!asset) return;
    setBusy(true);
    try {
      const refused = await apply(asset);
      if (refused) setMessage(refused);
    } finally {
      setBusy(false);
    }
  }

  const pickFile = async (): Promise<PickedAsset | null> => {
    const result = await DocumentPicker.getDocumentAsync({ type: Object.keys(ATTACHMENT_TYPES), multiple: false, copyToCacheDirectory: true, base64: false });
    const a = result.canceled ? null : result.assets?.[0];
    return a ? { uri: a.uri, name: a.name, mimeType: a.mimeType, size: a.size, file: a.file } : null;
  };

  async function open(item: TaskAttachment) {
    setMessage(null);
    if (offline) return setMessage(OPEN_OFFLINE);
    if (item.mimeType.startsWith('image/')) {
      const url = await signedUrl(item.filePath);
      return url ? setPhoto({ url, name: item.name }) : setMessage("Couldn't open it. Check the connection and try again.");
    }
    // The tab opens at the tap (Safari blocks it after an await), then goes to the file.
    const tab = openLater();
    const url = await signedUrl(item.filePath, item.name);
    if (!url) {
      tab.cancel();
      return setMessage("Couldn't open it. Check the connection and try again.");
    }
    if (!(await tab.go(url))) setMessage("Couldn't open a new tab for it.");
  }

  async function removeOne(item: TaskAttachment) {
    setMessage(null);
    try {
      await remove(item.id);
      showUndo(`Removed "${item.name}"`, () => void restore(item.id));
    } catch {
      setMessage("Couldn't remove it on this device. Try again.");
    }
  }

  return (
    <View style={styles.section} role="region" accessibilityLabel="Attachments">
      <View style={styles.head}>
        <ThemedText type="smallBold">Attachments</ThemedText>
        <View style={styles.actions}>
          <Link label="Add photo" disabled={busy || full} onPress={() => void add(pickPhoto)} />
          <Link label="Add file" disabled={busy || full} onPress={() => void add(pickFile)} />
          {/* S-14: the photo's items become subtasks and its details go into the notes; nothing is replaced. */}
          <Link
            label="Read a photo"
            a11y="Read a photo: add its items and details to this task"
            disabled={busy || full}
            onPress={() => void add(pickPhoto, (asset) => readPhoto(asset))}
          />
        </View>
      </View>

      {attachments.length === 0 && queued.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Photos, PDFs and office files, up to 10 MB each.
        </ThemedText>
      ) : null}

      {attachments.map((item) => (
        <View key={item.id} style={[styles.item, { backgroundColor: theme.backgroundElement }]}>
          <Pressable role="button" style={styles.itemMain} accessibilityLabel={`Open ${item.name}`} onPress={() => void open(item)}>
            <ThemedText type="small" numberOfLines={1}>
              {item.name}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {attachmentKind(item.mimeType)} · {formatBytes(item.sizeBytes)}
              {item.pending ? ' · Saving…' : ''}
            </ThemedText>
          </Pressable>
          <Link label="Remove" a11y={`Remove ${item.name}`} onPress={() => void removeOne(item)} />
        </View>
      ))}

      {queued.map((item) => (
        <View key={item.id} style={[styles.item, { backgroundColor: theme.backgroundElement }]}>
          <View style={styles.itemMain}>
            <ThemedText type="small" numberOfLines={1}>
              {item.name}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" role={item.state === 'failed' ? 'alert' : 'status'}>
              {attachmentKind(item.mimeType)} · {formatBytes(item.sizeBytes)} · {queuedLabel(item)}
            </ThemedText>
          </View>
          <View style={styles.actions}>
            {item.state === 'failed' ? <Link label="Retry" a11y={`Retry ${item.name}`} onPress={() => void retry(item.id)} /> : null}
            {item.state !== 'uploading' ? <Link label="Remove" a11y={`Remove ${item.name}`} onPress={() => void discard(item.id)} /> : null}
          </View>
        </View>
      ))}

      {busy ? (
        <ThemedText type="small" themeColor="textSecondary" role="status">
          Preparing the file…
        </ThemedText>
      ) : null}
      {full ? (
        <ThemedText type="small" themeColor="textSecondary">
          A task holds at most {ATTACHMENTS_PER_TASK} attachments.
        </ThemedText>
      ) : null}
      {message ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {message}
        </ThemedText>
      ) : null}

      <PhotoViewer photo={photo} onClose={() => setPhoto(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  head: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    flexShrink: 1,
    justifyContent: 'flex-end',
    gap: Spacing.three,
    alignItems: 'center',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
  itemMain: {
    flex: 1,
    gap: Spacing.half,
  },
  viewer: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    padding: Spacing.three,
    gap: Spacing.two,
    justifyContent: 'center',
  },
  viewerBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.two,
  },
  viewerText: {
    color: '#fff',
    flexShrink: 1,
  },
  photo: {
    flex: 1,
    width: '100%',
  },
});
