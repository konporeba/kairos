/** A short name for this device in the reminder device list, from its user agent (S-10). */
export function deviceLabel(userAgent: string, touchPoints = 0): string {
  const ua = userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\/|FxiOS\//.test(ua)
      ? 'Firefox'
      : /Chrome\/|CriOS\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  if (/iPhone/.test(ua)) return 'iPhone';
  // iPadOS reports itself as a Mac; touch points tell them apart.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return `Android · ${browser}`;
  if (/Macintosh|Mac OS X/.test(ua)) return `Mac · ${browser}`;
  if (/Windows/.test(ua)) return `Windows · ${browser}`;
  if (/Linux/.test(ua)) return `Linux · ${browser}`;
  return browser;
}

/** True on iPhone and iPad, where push needs the Home Screen app. */
export function isAppleMobile(userAgent: string, touchPoints = 0): boolean {
  const label = deviceLabel(userAgent, touchPoints);
  return label === 'iPhone' || label === 'iPad';
}
