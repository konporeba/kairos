import { useEffect, useState } from 'react';

/** The current time, refreshed every second while `on` (for a running timer's clock). */
export function useTicker(on: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}
