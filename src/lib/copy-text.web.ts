/**
 * Puts text on the clipboard; false when the browser refuses. It must be the first thing a press
 * handler does: iPhone (WebKit) only allows the write directly in the tap.
 *
 * Not expo-clipboard here: when the browser refuses, its web fallback reports success without
 * checking (SDK 58), and Kairos would record a promise for text that was never copied.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
