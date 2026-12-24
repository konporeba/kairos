import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { readCalendar } from '@/lib/ai-api';
import { readingMessage, replaceScreenshotMeetings } from '@/lib/calendar-import';

/** Long side of the image sent for reading (keeps uploads to a few hundred KB). */
const LONG_SIDE = 1600;

/** Picks or takes a picture and returns it as compressed base64 JPEG, or null if cancelled. */
async function pickImage(source: 'library' | 'camera'): Promise<string | null> {
  if (source === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('camera permission');
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1 };
  const result =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];
  const context = ImageManipulator.manipulate(asset.uri);
  if (Math.max(asset.width, asset.height) > LONG_SIDE) {
    context.resize(asset.width >= asset.height ? { width: LONG_SIDE } : { height: LONG_SIDE });
  }
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.7, base64: true });
  return saved.base64 ?? null;
}

/**
 * "Read calendar screenshot" on Today: a screenshot or photo of the work calendar becomes meetings
 * on the days it shows (replacing earlier screenshot meetings on those days; hand-added ones stay). The image goes
 * to the read-calendar function and is not stored. A failure never touches the plan.
 */
export function CalendarImport({ date }: { date: string }) {
  const { busy, message, run } = useCalendarImport(date);

  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <Button
          label="Calendar screenshot"
          icon="image"
          size="sm"
          variant="secondary"
          busy={busy}
          accessibilityLabel="Read calendar screenshot"
          accessibilityHint="Reads the meetings, and their days, from a picture of your work calendar"
          onPress={() => void run('library')}
        />
        {Platform.OS !== 'web' ? (
          <Button
            label="Take photo"
            icon="camera"
            size="sm"
            variant="secondary"
            disabled={busy}
            accessibilityHint="Photographs your calendar and reads the meetings"
            onPress={() => void run('camera')}
          />
        ) : null}
      </View>
      {message ? (
        <ThemedText type="small" themeColor="textSecondary" role="status">
          {message}
        </ThemedText>
      ) : null}
    </View>
  );
}

/**
 * The same as icon buttons (a picture, and on the iPhone a camera), for a section header; the reading's
 * message is the caller's to show, from `useCalendarImport`.
 */
export function CalendarImportButtons({ state }: { state: ReturnType<typeof useCalendarImport> }) {
  const { busy, run } = state;
  return (
    <>
      {Platform.OS !== 'web' ? (
        <IconButton
          icon="camera"
          size="sm"
          variant="outline"
          disabled={busy}
          accessibilityLabel="Photograph calendar"
          accessibilityHint="Photographs your calendar and reads the meetings"
          onPress={() => void run('camera')}
        />
      ) : null}
      <IconButton
        icon={busy ? 'clock' : 'image'}
        size="sm"
        variant="outline"
        disabled={busy}
        accessibilityLabel={busy ? 'Reading calendar screenshot' : 'Read calendar screenshot'}
        accessibilityHint="Reads the meetings, and their days, from a picture of your work calendar"
        onPress={() => void run('library')}
      />
    </>
  );
}

/** Picks or takes a calendar picture, reads it and replaces that day's screenshot meetings. */
export function useCalendarImport(date: string) {
  const { currentMeetings, addMeeting, removeMeeting } = useTasks();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run(source: 'library' | 'camera') {
    setMessage(null);
    let image: string | null;
    try {
      image = await pickImage(source);
    } catch {
      setMessage(source === 'camera' ? 'Kairos needs camera access to take the photo.' : "Couldn't open that image.");
      return;
    }
    if (!image) return;
    setBusy(true);
    try {
      const reading = await readCalendar({ image, mediaType: 'image/jpeg', date });
      if (reading) {
        const { remove, add } = replaceScreenshotMeetings(currentMeetings(), date, reading.meetings); // as they are now: the reading can take a minute
        for (const id of remove) await removeMeeting(id);
        for (const m of add) {
          await addMeeting({ planDate: m.date, startsAt: m.start, endsAt: m.end, title: m.title, source: 'screenshot' });
        }
      }
      setMessage(readingMessage(reading, date));
    } catch {
      setMessage("Couldn't save the meetings. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return { busy, message, run };
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
