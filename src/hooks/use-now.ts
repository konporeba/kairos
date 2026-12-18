import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/**
 * The current time, refreshed at the start of every minute and whenever the app comes back to
 * the foreground (so a plan re-flows as time passes, and the morning never shows yesterday).
 */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const msToNextMinute = (d: Date) => 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + 50;
    const tick = () => {
      clearTimeout(timer);
      const next = new Date();
      setNow(next);
      timer = setTimeout(tick, msToNextMinute(next));
    };
    timer = setTimeout(tick, msToNextMinute(new Date()));
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    const onVisible = () => {
      if (globalThis.document?.visibilityState === 'visible') tick();
    };
    globalThis.document?.addEventListener?.('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      appState.remove();
      globalThis.document?.removeEventListener?.('visibilitychange', onVisible);
    };
  }, []);
  return now;
}
