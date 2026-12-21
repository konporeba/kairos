import { useEffect, useState } from 'react';

/** The current time, refreshed every second while `on` (for a running timer's clock). */
export function useTicker(on: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    // Read the time straight away (a timer may start long after the screen opened), then each second.
    const first = setTimeout(() => setNow(new Date()), 0);
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [on]);
  return now;
}
