import { type TextStyle, type StyleProp } from 'react-native';

import { ThemedText } from '@/components/themed-text';

// Stamped by `npm run build:web` (scripts/write-version.mjs reads the same values
// for dist/version.json, which the CI smoke check compares with the commit).
const sha = process.env.EXPO_PUBLIC_BUILD_SHA;
const time = process.env.EXPO_PUBLIC_BUILD_TIME;

/** Quiet "build abc1234 · 13 Dec 14:05" label; "dev build" when not stamped. */
export function buildLabel(): string {
  if (!sha) return 'dev build';
  const when = time ? new Date(time) : null;
  const stamp =
    when && !Number.isNaN(when.getTime())
      ? ` · ${when.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
      : '';
  return `build ${sha.slice(0, 7)}${stamp}`;
}

export function BuildVersion({ style }: { style?: StyleProp<TextStyle> }) {
  return (
    <ThemedText type="code" themeColor="textSecondary" style={style}>
      {buildLabel()}
    </ThemedText>
  );
}
