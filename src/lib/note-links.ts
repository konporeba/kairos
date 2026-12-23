// Links in a task's notes (S-15): notes are plain text, and http(s) URLs in them are shown as
// links that open in the browser. Pure: no rendering, storage or network here.

/** A run of note text; `url` when the run is a link (its text is the URL as written). */
export type NotePart = { text: string; url?: string };

// A URL starts with http:// or https:// at a word start and runs to the next space or bracket.
const URL_START = /\bhttps?:\/\/[^\s<>"'`]+/gi;
// Punctuation that ends a sentence rather than the URL.
const TRAILING = /[.,;:!?]+$/;

/** Whether text parses as an http(s) URL with a dotted host (as ai-api's isWebUrl, plus the dot). */
function isLink(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && /\.[^.]/.test(url.hostname);
  } catch {
    return false;
  }
}

/** Drops a closing bracket the URL did not open, e.g. "(see https://a.pl/x)". */
function trimUnbalanced(url: string): string {
  let out = url;
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']] as const) {
    while (out.endsWith(close) && out.split(open).length < out.split(close).length) out = out.slice(0, -1);
  }
  return out;
}

/** The text split into plain runs and links, in order; joined back, the runs give the text unchanged. */
export function splitLinks(text: string): NotePart[] {
  const parts: NotePart[] = [];
  let at = 0;
  for (const match of text.matchAll(URL_START)) {
    const start = match.index;
    let url = match[0];
    // Trailing punctuation and unbalanced brackets may alternate: "(https://a.pl/x)."
    for (let before = ''; before !== url; ) {
      before = url;
      url = trimUnbalanced(url.replace(TRAILING, ''));
    }
    if (!isLink(url)) continue;
    if (start > at) parts.push({ text: text.slice(at, start) });
    parts.push({ text: url, url });
    at = start + url.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
