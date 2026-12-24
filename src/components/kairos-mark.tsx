import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

/**
 * The Horizon mark in the Daylight palette: a mint-to-lavender sun rising over the line of
 * the day, on deep ink. Same drawing as design/identity/horizon/icon.svg (the app icon).
 */
export function KairosMark({ size = 32 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden>
      <Defs>
        <LinearGradient id="kairos-sun" x1="292" y1="310" x2="732" y2="530" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor="#7DF0D8" />
          <Stop offset="1" stopColor="#B7A6FF" />
        </LinearGradient>
      </Defs>
      <Rect width="1024" height="1024" rx="236" fill="#151A2D" />
      <Path d="M292 530 A220 220 0 0 1 732 530 Z" fill="url(#kairos-sun)" />
      <Rect x="200" y="570" width="624" height="64" rx="32" fill="#F4F5FA" />
      <Rect x="300" y="674" width="424" height="40" rx="20" fill="#4B5472" />
    </Svg>
  );
}
