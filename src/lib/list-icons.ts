// Interface icons for lists and tags (round three): the one the owner picked, else one guessed
// from the name's leading emoji or its words ("🏠 PERSONAL" → home, "📊-reporting" → chart,
// "githubcopilot" → code), else the default (a list's lines, a tag's #). Names keep their emoji
// as stored (TickTick import matches by name); screens show them without it, beside the icon.
// Pure.
import type { IconName } from '@/components/icon';

/** The icons offered in the picker, in the order shown. */
export const PICKER_ICONS: readonly IconName[] = [
  'list', 'inbox', 'folder', 'briefcase', 'target', 'star', 'flag', 'bookmark',
  'lightbulb', 'rocket', 'trophy', 'zap', 'sparkles', 'bot', 'cpu', 'code',
  'server', 'monitor', 'smartphone', 'settings', 'wrench', 'puzzle', 'globe', 'chart',
  'chartPie', 'trend', 'presentation', 'clipboardList', 'notes', 'newspaper', 'calendar', 'clock',
  'users', 'user', 'mail', 'phone', 'video', 'building', 'home', 'heart',
  'stethoscope', 'pill', 'dumbbell', 'bike', 'mountain', 'trees', 'leaf', 'sprout',
  'pawPrint', 'baby', 'utensils', 'coffee', 'shoppingCart', 'bag', 'gift', 'partyPopper',
  'wallet', 'piggyBank', 'creditCard', 'bookOpen', 'graduationCap', 'brain', 'plane', 'car',
  'mapPin', 'music', 'headphones', 'film', 'camera', 'palette', 'shield', 'key',
  'lock', 'hash', 'tag',
];

const PICKABLE = new Set<string>(PICKER_ICONS);

/** Leading emoji → icon. Keys are the emoji without variation selectors. */
const EMOJI: Record<string, IconName> = {
  '🏠': 'home', '🏡': 'home', '🎯': 'target', '💡': 'lightbulb', '💼': 'briefcase', '🤖': 'bot',
  '⚙': 'settings', '🛠': 'wrench', '🔧': 'wrench', '🌐': 'globe', '🎓': 'graduationCap', '📚': 'bookOpen',
  '📖': 'bookOpen', '❤': 'heart', '💚': 'heart', '💙': 'heart', '💰': 'wallet', '💵': 'wallet',
  '💳': 'creditCard', '🐷': 'piggyBank', '🎉': 'partyPopper', '🥳': 'partyPopper', '🧩': 'puzzle',
  '📊': 'chart', '📈': 'trend', '📉': 'trend', '🚀': 'rocket', '🛒': 'shoppingCart', '🛍': 'bag',
  '🎁': 'gift', '✈': 'plane', '🚗': 'car', '🚲': 'bike', '💪': 'dumbbell', '🏋': 'dumbbell',
  '🏃': 'dumbbell', '🩺': 'stethoscope', '🏥': 'stethoscope', '💊': 'pill', '📧': 'mail', '✉': 'mail',
  '📞': 'phone', '📱': 'smartphone', '💻': 'monitor', '🖥': 'monitor', '🎬': 'film', '🎥': 'video',
  '📹': 'video', '🎵': 'music', '🎶': 'music', '🎧': 'headphones', '🎨': 'palette', '🔒': 'lock',
  '🔑': 'key', '🛡': 'shield', '📅': 'calendar', '🗓': 'calendar', '⏰': 'clock', '⭐': 'star',
  '🌟': 'star', '🏆': 'trophy', '🌱': 'sprout', '🌿': 'leaf', '🍃': 'leaf', '🌳': 'trees',
  '🌲': 'trees', '⛰': 'mountain', '🏔': 'mountain', '🍽': 'utensils', '🍴': 'utensils', '☕': 'coffee',
  '📝': 'notes', '📄': 'notes', '📋': 'clipboardList', '🗂': 'folder', '📁': 'folder', '🏢': 'building',
  '👥': 'users', '👤': 'user', '🧠': 'brain', '🐾': 'pawPrint', '🐶': 'pawPrint', '🐱': 'pawPrint',
  '👶': 'baby', '📰': 'newspaper', '📷': 'camera', '📸': 'camera', '📍': 'mapPin', '🗺': 'mapPin',
  '⚡': 'zap', '✨': 'sparkles', '🚩': 'flag', '🔖': 'bookmark', '📌': 'bookmark', '🎤': 'presentation',
};

/** Words in a name → icon, first match wins (checked on the name in lower case, no emoji). */
const WORDS: [RegExp, IconName][] = [
  [/\b(home|house|dom|household)\b/, 'home'],
  [/meeting|spotkan/, 'users'],
  [/\b(work|praca|office|job)\b|work tasks/, 'briefcase'],
  [/project|projekt/, 'lightbulb'],
  [/automat/, 'settings'],
  [/github|code|dev\b|program/, 'code'],
  [/\bai\b|agent|copilot|llm|gpt/, 'bot'],
  [/\bmcp\b|cpu|tech/, 'cpu'],
  [/fabric|server|database|infra/, 'server'],
  [/power ?bi|report|kpi|dashboard/, 'chart'],
  [/analytic|data/, 'chartPie'],
  [/digital|web|online|internet/, 'globe'],
  [/learn|study|course|nauka|szkolen/, 'graduationCap'],
  [/read|book|ksiaz|książ/, 'bookOpen'],
  [/health|zdrow|doctor|lekarz/, 'heart'],
  [/sport|gym|fitness|trening|run/, 'dumbbell'],
  [/financ|money|budget|finans|bank/, 'wallet'],
  [/social|party|friend|event/, 'partyPopper'],
  [/system/, 'puzzle'],
  [/shop|buy|zakup|grocer/, 'shoppingCart'],
  [/travel|trip|podr|urlop|holiday|vacation/, 'plane'],
  [/car|auto\b|samoch/, 'car'],
  [/family|rodzin|kids|dzieci/, 'users'],
  [/personal|private|prywat|me\b/, 'user'],
  [/idea|pomys/, 'lightbulb'],
  [/goal|cel\b/, 'target'],
  [/email|mail/, 'mail'],
  [/call|phone|telefon/, 'phone'],
];

// A leading run of emoji (with variation selectors, skin tones, joiners and keycaps), then any
// spaces, dashes, dots or colons that separate it from the name.
const LEADING_EMOJI = /^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE0F}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}])+[\s\-–—_.:]*/u;

/** The name as screens show it: without its leading emoji ("🎯 WORK TASKS" → "WORK TASKS"). */
export function displayName(name: string): string {
  const rest = name.replace(LEADING_EMOJI, '').trim();
  return rest || name.trim();
}

/** The name's leading emoji, if any (variation selectors removed). */
export function leadingEmoji(name: string): string | null {
  const m = name.match(LEADING_EMOJI);
  if (!m) return null;
  const first = [...m[0].replace(/[\s\-–—_.:]+$/u, '')].filter((c) => !/[\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/u.test(c))[0];
  return first ?? null;
}

/** The icon for a list or tag: the one picked, else guessed from its name, else the default. */
export function iconFor(item: { name: string; icon?: string | null }, kind: 'list' | 'tag'): IconName {
  if (item.icon && PICKABLE.has(item.icon)) return item.icon as IconName;
  return guessIcon(item.name) ?? (kind === 'list' ? 'list' : 'hash');
}

/** An icon guessed from a name's emoji or words, or null. */
export function guessIcon(name: string): IconName | null {
  const emoji = leadingEmoji(name);
  if (emoji && EMOJI[emoji]) return EMOJI[emoji];
  const words = displayName(name).toLowerCase().replace(/[-_]/g, ' ');
  for (const [re, icon] of WORDS) if (re.test(words)) return icon;
  return null;
}
