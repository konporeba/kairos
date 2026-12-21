import { overlay, type Change } from '@/lib/sync-model';
import { parseWeekFigures, parseWins, weeklyReviewEntity, weeklyReviewId, type WeeklyReview } from '@/lib/weekly-reviews';

const OWNER = '27000000-0000-4000-8000-000000000001';

const change = (row_id: string, fields: Record<string, unknown>, edited_at: string, source: Change['source'] = 'owner'): Change => ({
  id: `c-${edited_at}`,
  entity: 'weekly_review',
  row_id,
  edited_at,
  source,
  fields,
});

describe('weeklyReviewId', () => {
  it('matches the server (sync.weekly_review_id) for the shared case', () => {
    expect(weeklyReviewId(OWNER, '2027-01-04')).toBe('1275da4d-ea42-4eb3-9efb-e191c537645b');
  });
});

describe('weeklyReviewEntity', () => {
  const id = weeklyReviewId(OWNER, '2027-01-04');

  it('a review opened before its summary is created on the device with its week', () => {
    const [row] = overlay(weeklyReviewEntity, [], [change(id, { week_start: '2027-01-04', opened_at: '2027-01-10T10:00:00Z' }, '2027-01-10T10:00:00Z')]);
    expect(row).toMatchObject({ id, weekStart: '2027-01-04', openedAt: '2027-01-10T10:00:00Z', summarisedAt: null, pending: true });
    expect(weeklyReviewEntity.create(id, { opened_at: '2027-01-10T10:00:00Z' })).toBeNull();
  });

  it('opened_at and finished_at: the first write wins; the AI never writes', () => {
    const stored = weeklyReviewEntity.fromRow({ id, week_start: '2027-01-04', finished_at: '2027-01-10T19:00:00Z', field_edited_at: {}, field_source: {} });
    const [row] = overlay(weeklyReviewEntity, [stored], [
      change(id, { finished_at: '2027-01-11T08:00:00Z' }, '2027-01-11T08:00:00Z'),
      change(id, { opened_at: '2027-01-11T08:00:00Z' }, '2027-01-11T08:00:01Z', 'ai'),
      change(id, { opened_at: '2027-01-10T18:00:00Z' }, '2027-01-11T08:00:02Z'),
    ]);
    expect(row.finishedAt).toBe('2027-01-10T19:00:00Z');
    expect(row.openedAt).toBe('2027-01-10T18:00:00Z');
  });

  it('reads the server row and its figures leniently', () => {
    const row: WeeklyReview = weeklyReviewEntity.fromRow({
      id,
      week_start: '2027-01-04',
      summarised_at: '2027-01-10T17:00:00Z',
      summary_status: 'odd',
      summary_text: '',
      figures: {
        week_start: '2027-01-04',
        week_end: '2027-01-10',
        so_far: true,
        completed: 23,
        planned: { hit: 4, missed: 1 },
        wins: [{ task_id: 'a', title: 'Quote', quadrant: 1, kept_promise: true, completed_at: '2027-01-06T11:00:00Z' }, { quadrant: 9 }],
        slipped_total: 6,
      },
    });
    expect(row.summaryStatus).toBeNull();
    expect(row.summaryText).toBeNull();
    expect(row.figures).toMatchObject({
      weekStart: '2027-01-04',
      soFar: true,
      completed: 23,
      planned: { hit: 4, missed: 1, planned: 0 },
      postpones: { count: 0 },
      slippedTotal: 6,
      lateFollowUps: 0,
    });
    expect(row.figures?.wins.map((w) => w.quadrant)).toEqual([1, 4]);
    expect(parseWeekFigures({ completed: 3 })).toBeNull();
    expect(parseWeekFigures(null)).toBeNull();
  });

  it('keeps every review on the device', () => {
    expect(weeklyReviewEntity.keep(weeklyReviewEntity.fromRow({ id, week_start: '2020-01-06' }), new Date())).toBe(true);
  });

  it('reads the full wins list (weekly_review_wins) leniently', () => {
    expect(parseWins([{ task_id: 'a', title: 'Ship', quadrant: 2, kept_promise: true, completed_at: '2027-01-05T10:00:00Z' }, { quadrant: 9 }, 'x'])).toEqual([
      { taskId: 'a', title: 'Ship', quadrant: 2, keptPromise: true, completedAt: '2027-01-05T10:00:00Z' },
      { taskId: '', title: '', quadrant: 4, keptPromise: false, completedAt: '' },
      { taskId: '', title: '', quadrant: 4, keptPromise: false, completedAt: '' },
    ]);
    expect(parseWins(null)).toEqual([]);
  });
});
