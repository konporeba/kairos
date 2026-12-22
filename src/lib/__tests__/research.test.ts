import type { ResearchRun } from '@/lib/ai-api';
import {
  chosenOption,
  currentAndEarlier,
  failureMessage,
  hasFailed,
  isActive,
  isStalled,
  kindLabel,
  pickedDetail,
  placeFacts,
  priceLabel,
  researchedLabel,
  researchSuggested,
  whenLabel,
} from '@/lib/research';

const place = (index: number, name: string) => ({ index, name, url: `https://${name}.pl`, reason: 'Close by', phone: '12 000 00 00', rating: 4.8, reviews: 164, distanceKm: 2.5 });
const kettle = { index: 0, name: 'Bosch TWK3P420', price: 129.99, currency: 'PLN', shop: 'Allegro', url: 'https://allegro.pl/k', otherShops: [], reason: 'Cheapest' };

function run(id: string, over: Partial<ResearchRun> = {}): ResearchRun {
  return {
    id,
    taskId: 't1',
    kind: 'nearby',
    query: null,
    status: 'done',
    error: null,
    result: { kind: 'nearby', summary: 's', options: [place(0, 'a'), place(2, 'c')] },
    model: 'claude-opus-5-5',
    createdAt: '2027-01-11T09:00:00',
    finishedAt: '2027-01-11T09:01:00',
    chosenIndex: null,
    ...over,
  };
}

describe('current and earlier runs', () => {
  it('the newest run is current; earlier is the newest readable done run before it', () => {
    const failed = run('r3', { status: 'failed', result: null, error: 'boom' });
    const runs = [failed, run('r2'), run('r1')];
    expect(currentAndEarlier(runs)).toEqual({ current: failed, earlier: runs[1] });
    expect(currentAndEarlier([run('r1')])).toEqual({ current: expect.objectContaining({ id: 'r1' }), earlier: null });
    expect(currentAndEarlier([])).toEqual({ current: null, earlier: null });
  });

  it('a queued or running run is active', () => {
    expect(isActive(run('a', { status: 'queued', result: null }))).toBe(true);
    expect(isActive(run('a', { status: 'running', result: null }))).toBe(true);
    expect(isActive(run('a'))).toBe(false);
    expect(isActive(null)).toBe(false);
  });
});

describe('the picked option', () => {
  it('is found by its stored position, on any kept run', () => {
    const runs = [run('r2'), run('r1', { chosenIndex: 2 })];
    expect(chosenOption(runs)).toEqual({ run: runs[1], option: expect.objectContaining({ name: 'c' }) });
    expect(chosenOption([run('r1')])).toBeNull();
    expect(chosenOption([run('r1', { chosenIndex: 1 })])).toBeNull();
  });

  it('shows a price and shop for a product, a phone or address for a place', () => {
    expect(pickedDetail(kettle)).toBe('129.99 PLN at Allegro');
    expect(pickedDetail(place(0, 'a'))).toBe('12 000 00 00');
    expect(pickedDetail({ index: 0, name: 'b', url: 'https://b.pl', reason: 'r', address: 'ul. Kalwaryjska 1' })).toBe('ul. Kalwaryjska 1');
    expect(pickedDetail({ index: 0, name: 'b', url: 'https://b.pl', reason: 'r' })).toBeNull();
    expect(priceLabel(179, 'PLN')).toBe('179 PLN');
    expect(priceLabel(12.5, '')).toBe('12.50');
  });
});

describe('labels', () => {
  const now = new Date('2027-01-11T15:00:00');

  it('says when a run was researched, in the device time', () => {
    expect(researchedLabel(run('r'), now)).toBe('Researched today 09:01');
    expect(whenLabel('2027-01-10T18:05:00', now)).toBe('yesterday 18:05');
    expect(whenLabel('2027-01-03T09:15:00', now)).toBe('3 Jan 09:15');
    expect(whenLabel('2026-12-20T09:15:00', now)).toBe('20 Dec 2026 09:15');
    expect(researchedLabel(run('r', { finishedAt: null }), now)).toBe('Researched today 09:00');
  });

  it('names the kinds', () => {
    expect([kindLabel('nearby'), kindLabel('products'), kindLabel('topic')]).toEqual(['Nearby', 'Products', 'Topic']);
  });

  it('explains a failure with the server reason when there is one', () => {
    expect(failureMessage(run('r', { status: 'failed', result: null, error: "Research didn't finish in time." }))).toBe(
      "Couldn't finish research. Research didn't finish in time.",
    );
    expect(failureMessage(run('r', { status: 'failed', result: null }))).toBe("Couldn't finish research.");
    expect(failureMessage(run('r', { result: null }))).toBe("Couldn't finish research. The results couldn't be read.");
    expect(hasFailed(run('r', { result: null }))).toBe(true);
    expect(hasFailed(run('r'))).toBe(false);
  });

  it("leads a place card with its rating, reviews and distance when found", () => {
    expect(placeFacts(place(0, 'a'))).toBe('4.8 ★ (164 reviews) · 2.5 km');
    expect(placeFacts({ index: 0, name: 'b', url: 'https://b.pl', reason: 'r', rating: 4 })).toBe('4 ★');
    expect(placeFacts({ index: 0, name: 'b', url: 'https://b.pl', reason: 'r' })).toBe('');
  });
});

describe('the research suggestion (S-28)', () => {
  const open = { researchHint: 'nearby' as const, researchDismissedAt: null, completedAt: null };
  it('shows the hinted kind on an open task', () => {
    expect(researchSuggested(open)).toBe('nearby');
    expect(researchSuggested({ ...open, researchHint: null })).toBeNull();
  });
  it('goes away once dismissed (or researched) and on a done task', () => {
    expect(researchSuggested({ ...open, researchDismissedAt: '2026-12-22T10:00:00Z' })).toBeNull();
    expect(researchSuggested({ ...open, completedAt: '2026-12-22T10:00:00Z' })).toBeNull();
  });
});

describe('a stalled run (review F4)', () => {
  const at = (iso: string) => new Date(iso);
  const active = run('r', { status: 'queued', result: null, createdAt: '2026-12-22T10:00:00Z' });
  it('stalls 6 minutes after it was queued', () => {
    expect(isStalled(active, at('2026-12-22T10:05:59Z'))).toBe(false);
    expect(isStalled(active, at('2026-12-22T10:06:00Z'))).toBe(true);
  });
  it('a finished run never stalls', () => {
    expect(isStalled({ ...active, status: 'done' }, at('2026-12-23T10:00:00Z'))).toBe(false);
  });
});
