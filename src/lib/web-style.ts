import { Platform } from 'react-native';

/**
 * CSS that React Native's style types don't describe (gradients, blur, keyframes,
 * transitions), applied on the web only — the surface Kairos ships on. Elsewhere it is an
 * empty style, so native layouts fall back to the plain look.
 */
export function webOnly<T = object>(style: Record<string, unknown>): T {
  return (Platform.OS === 'web' ? style : {}) as T;
}

export const isWeb = Platform.OS === 'web';
