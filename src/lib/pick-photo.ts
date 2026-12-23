// Picking a photo for an attachment or a photo capture (S-15, S-14), with expo-image-picker (SDK
// 58). On the web the library picker is a file input: on an iPhone its sheet also offers the
// camera, so the web needs no camera button of its own. Call these straight from a tap: a
// browser blocks a picker opened later.
import * as ImagePicker from 'expo-image-picker';

import type { PickedAsset } from '@/lib/attachment-prepare';

function assetOf(result: ImagePicker.ImagePickerResult): PickedAsset | null {
  const a = result.canceled ? null : result.assets?.[0];
  return a ? { uri: a.uri, name: a.fileName ?? 'photo.jpg', mimeType: a.mimeType, size: a.fileSize, file: a.file, width: a.width, height: a.height } : null;
}

/** A photo from the library (web: the file input), or null when the owner cancelled. */
export async function pickPhoto(): Promise<PickedAsset | null> {
  return assetOf(await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 }));
}

export class CameraDeniedError extends Error {}

/** A photo taken with the camera (native), or null when the owner cancelled. Throws CameraDeniedError without permission. */
export async function takePhoto(): Promise<PickedAsset | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new CameraDeniedError('Kairos can’t use the camera. Allow it in Settings, or choose a photo instead.');
  return assetOf(await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 }));
}
