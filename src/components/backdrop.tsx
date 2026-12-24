import { StyleSheet, View, type ViewStyle } from 'react-native';

import { useTheme } from '@/hooks/use-theme';
import { isWeb, webOnly } from '@/lib/web-style';

/**
 * The quiet scenery behind a screen: a mint glow top right, a lavender glow bottom left and a
 * dotted grid fading out of the top-right corner (web only; a plain background elsewhere).
 */
export function Backdrop() {
  const theme = useTheme();
  if (!isWeb) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} aria-hidden>
      <View
        style={[
          StyleSheet.absoluteFill,
          webOnly<ViewStyle>({
            backgroundImage: `radial-gradient(560px 380px at 100% -40px, ${theme.glowA}80, transparent 70%), radial-gradient(520px 420px at -80px 100%, ${theme.glowB}66, transparent 70%)`,
          }),
        ]}
      />
      <View
        style={[
          styles.dots,
          webOnly<ViewStyle>({
            backgroundImage: `radial-gradient(${theme.dots}2E 1px, transparent 1.3px)`,
            backgroundSize: '14px 14px',
            maskImage: 'radial-gradient(260px 220px at 100% 0%, black 20%, transparent 75%)',
            WebkitMaskImage: 'radial-gradient(260px 220px at 100% 0%, black 20%, transparent 75%)',
          }),
        ]}
      />
      <View
        style={[
          styles.dotsLow,
          webOnly<ViewStyle>({
            backgroundImage: `radial-gradient(${theme.dots}24 1px, transparent 1.3px)`,
            backgroundSize: '14px 14px',
            maskImage: 'radial-gradient(240px 200px at 0% 100%, black 15%, transparent 75%)',
            WebkitMaskImage: 'radial-gradient(240px 200px at 0% 100%, black 15%, transparent 75%)',
          }),
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  dots: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 320,
    height: 260,
  },
  dotsLow: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 300,
    height: 240,
  },
});
