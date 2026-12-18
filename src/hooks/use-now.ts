import { useEffect, useState } from 'react';

/** The current time, refreshed at the start of every minute (so a plan re-flows as time passes). */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const next = new Date();
      setNow(next);
      timer = setTimeout(tick, 60_000 - (next.getSeconds() * 1000 + next.getMilliseconds()) + 50);
    };
    timer = setTimeout(tick, 60_000 - (new Date().getSeconds() * 1000 + new Date().getMilliseconds()) + 50);
    return () => clearTimeout(timer);
  }, []);
  return now;
}
