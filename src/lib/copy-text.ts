import * as Clipboard from 'expo-clipboard';

/** Puts text on the clipboard; false when the system refuses. Call it first in a press handler. */
export async function copyText(text: string): Promise<boolean> {
  try {
    return await Clipboard.setStringAsync(text);
  } catch {
    return false;
  }
}
