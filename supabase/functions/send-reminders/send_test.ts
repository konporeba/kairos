import assert from 'node:assert/strict';

import { b64url, importVapid, type PushRequest } from '../_shared/webpush.ts';
import {
  appUrlFrom,
  type Claim,
  declarative,
  type DeviceRow,
  dayIn,
  followUpNotification,
  habitNotification,
  type HabitState,
  reminderNotification,
  type ReminderTask,
  type PushReply,
  type SendDeps,
  sendToOwner,
  type SweepDeps,
  sweepReminders,
  testNotification,
  weeklyHeadline,
  type WeeklyReviewState,
  weeklySummaryNotification,
  weekStartOf,
  type WrapUpState,
  wrapUpNotification,
} from './send.ts';

async function device(id: string, endpoint: string): Promise<DeviceRow> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { id, label: `Device ${id}`, endpoint, p256dh: b64url(raw), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) };
}

async function fakeDeps(devices: DeviceRow[], statuses: Record<string, number | Error | PushReply>) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair;
  const key = await importVapid(JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), 'mailto:o@example.com');
  const log: string[] = [];
  const sent: PushRequest[] = [];
  const deps: SendDeps = {
    devices: () => Promise.resolve(devices),
    key: () => Promise.resolve(key),
    post(request) {
      sent.push(request);
      const s = statuses[request.endpoint];
      return s instanceof Error ? Promise.reject(s) : Promise.resolve(typeof s === 'object' ? s : { status: s ?? 201 });
    },
    succeeded: (id) => Promise.resolve(void log.push(`ok ${id}`)),
    failed: (id) => Promise.resolve(void log.push(`failed ${id}`)),
    remove: (id) => Promise.resolve(void log.push(`removed ${id}`)),
  };
  return { deps, log, sent };
}

Deno.test('sendToOwner: every device gets it; gone devices are removed, failures counted', async () => {
  const devices = [
    await device('a', 'https://web.push.apple.com/a'),
    await device('b', 'https://fcm.googleapis.com/b'),
    await device('c', 'https://updates.push.services.mozilla.com/c'),
    await device('d', 'https://web.push.apple.com/d'),
  ];
  const { deps, log, sent } = await fakeDeps(devices, {
    'https://fcm.googleapis.com/b': 410,
    'https://updates.push.services.mozilla.com/c': 429,
    'https://web.push.apple.com/d': new Error('network down'),
  });
  const results = await sendToOwner(deps, 'owner', testNotification('https://app.example'), { ttl: 300, urgency: 'high' });
  assert.equal(sent.length, 4);
  assert.deepEqual(log, ['ok a', 'removed b', 'failed c', 'failed d']);
  assert.deepEqual(
    results.map((r) => [r.id, r.ok, r.status, r.gone]),
    [['a', true, 201, false], ['b', false, 410, true], ['c', false, 429, false], ['d', false, 0, false]],
  );
  assert.equal(sent[0].headers.Urgency, 'high');
});

Deno.test('sendToOwner: no devices → nothing sent, and the key is not needed', async () => {
  const { deps, sent } = await fakeDeps([], {});
  deps.key = () => Promise.reject(new Error('no key'));
  assert.deepEqual(await sendToOwner(deps, 'owner', testNotification('https://app.example'), { ttl: 60 }), []);
  assert.equal(sent.length, 0);
});

Deno.test('declarative: the WebKit shape with title and navigate', () => {
  assert.deepEqual(declarative({ title: 'T', navigate: 'https://app.example/task/1', tag: 'x' }), {
    web_push: 8030,
    notification: { lang: 'en', dir: 'ltr', title: 'T', navigate: 'https://app.example/task/1', tag: 'x' },
  });
});

Deno.test('appUrlFrom: https or localhost only; trailing slash dropped; production otherwise', () => {
  assert.equal(appUrlFrom('https://preview.example/'), 'https://preview.example');
  assert.equal(appUrlFrom('http://localhost:8081'), 'http://localhost:8081');
  assert.equal(appUrlFrom('http://evil.example'), 'https://kairos.konporeba.workers.dev');
  assert.equal(appUrlFrom(undefined), 'https://kairos.konporeba.workers.dev');
});


const TASK = (id: string, more: Partial<ReminderTask> = {}): ReminderTask => ({
  id,
  title: `Task ${id}`,
  due_date: '2027-01-15',
  due_time: '14:00',
  completed_at: null,
  deleted_at: null,
  ...more,
});

Deno.test('reminderNotification: when it is due, in words; link and tag per task', () => {
  const at = (more: Partial<ReminderTask>) => reminderNotification(TASK('11111111-2222-3333-4444-555555555555', more), '2027-01-15', 'https://app.example').body;
  assert.equal(at({}), 'Due 14:00');
  assert.equal(at({ due_time: null }), 'Due today');
  assert.equal(at({ due_date: '2027-01-16' }), 'Due tomorrow 14:00');
  assert.equal(at({ due_date: '2027-01-16', due_time: null }), 'Due tomorrow');
  assert.equal(at({ due_date: '2027-01-22', due_time: null }), 'Due Fri 22 Jan');
  assert.equal(at({ due_date: '2027-01-14' }), 'Overdue');
  const n = reminderNotification(TASK('11111111-2222-3333-4444-555555555555'), '2027-01-15', 'https://app.example');
  assert.equal(n.navigate, 'https://app.example/task/11111111-2222-3333-4444-555555555555');
  assert.equal(n.tag, 'reminder-11111111-2222-3333-4444-555555555555');
});

async function sweepDeps(
  claims: Claim[],
  tasks: ReminderTask[],
  devices: DeviceRow[],
  statuses: Record<string, number | PushReply>,
  wrapUp: Record<string, WrapUpState> = {},
  reviews: Record<string, WeeklyReviewState> = {},
  habits: Record<string, HabitState> = {},
) {
  const { deps, sent } = await fakeDeps(devices, statuses);
  const finished: string[] = [];
  const runs: string[] = [];
  const taskReads: string[][] = [];
  const sweep: SweepDeps = {
    ...deps,
    claimed: () => Promise.resolve(claims),
    tasks: (ids) => (taskReads.push(ids), Promise.resolve(tasks.filter((t) => ids.includes(t.id)))),
    wrapUpState: (owner, date) => Promise.resolve(wrapUp[`${owner} ${date}`] ?? { wrapped: false, dayOff: false }),
    weeklyReview: (owner, weekStart) => Promise.resolve(reviews[`${owner} ${weekStart}`] ?? null),
    habitState: (habitId, day) => Promise.resolve(habits[`${habitId} ${day}`] ?? null),
    timeZone: () => Promise.resolve('Europe/Warsaw'),
    finish: (id, status, detail) => Promise.resolve(void finished.push(`${id} ${status} ${detail}`)),
    logRun: (owner, status, detail) => Promise.resolve(void runs.push(`${owner} ${status} ${detail}`)),
    pendingOwners: () => Promise.resolve(['o1']),
    today: () => '2027-01-15',
    appUrl: 'https://app.example',
  };
  return { sweep, finished, runs, sent, taskReads };
}

const claim = (id: number, task: string, owner = 'o1', kind: Claim['kind'] = 'reminder'): Claim => ({
  id,
  owner_id: owner,
  task_id: task,
  kind,
  fire_at: '2027-01-15T12:45:00Z',
});

Deno.test('sweepReminders: sends open tasks, skips done ones, one run row per owner', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, runs } = await sweepDeps(
    [claim(1, 'a'), claim(2, 'b'), claim(3, 'gone')],
    [TASK('a'), TASK('b', { completed_at: '2027-01-15T10:00:00Z' })],
    [phone],
    {},
  );
  assert.deepEqual(await sweepReminders(sweep), { sent: 1, skipped: 2, retry: 0 });
  assert.deepEqual(finished, [
    '1 sent Delivered to 1 of 1 devices',
    '2 sent Skipped: the task was done or deleted',
    '3 sent Skipped: the task was done or deleted',
  ]);
  assert.deepEqual(runs, ['o1 ok Sent 1 reminder']);
});

Deno.test('sweepReminders: every device failing leaves the claim for a retry and logs a failure', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, runs } = await sweepDeps([claim(1, 'a')], [TASK('a')], [phone], { 'https://web.push.apple.com/p': 503 });
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 0, retry: 1 });
  assert.deepEqual(finished, ['1 claimed Not delivered (503); will retry']);
  assert.deepEqual(runs, ['o1 failed 1 reminder not delivered yet']);
});

Deno.test('sweepReminders: no devices (or only gone ones) counts as handled: Due now shows it', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const none = await sweepDeps([claim(1, 'a')], [TASK('a')], [], {});
  await sweepReminders(none.sweep);
  assert.deepEqual(none.finished, ['1 sent No devices: shown in Due now only']);
  const gone = await sweepDeps([claim(1, 'a')], [TASK('a')], [phone], { 'https://web.push.apple.com/p': 410 });
  await sweepReminders(gone.sweep);
  assert.deepEqual(gone.finished, ['1 sent No devices: shown in Due now only']);
});

Deno.test('sweepReminders: nothing claimed → nothing read or logged', async () => {
  const { sweep, runs } = await sweepDeps([], [], [], {});
  sweep.tasks = () => Promise.reject(new Error('should not read'));
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 0, retry: 0 });
  assert.deepEqual(runs, []);
});

Deno.test('sweepReminders: a device failing while another got it marks it sent but logs a failed run', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const laptop = await device('l', 'https://fcm.googleapis.com/l');
  const { sweep, finished, runs } = await sweepDeps([claim(1, 'a')], [TASK('a')], [phone, laptop], { 'https://fcm.googleapis.com/l': 403 });
  assert.deepEqual(await sweepReminders(sweep), { sent: 1, skipped: 0, retry: 0 });
  assert.deepEqual(finished, ['1 sent Delivered to 1 of 2 devices']);
  assert.equal(runs.length, 1);
  assert.match(runs[0], /^o1 failed Sent 1 reminder, but not to every device: .*\(403\)$/);
});

Deno.test('sweepReminders: a crash before sending logs a failed run and rethrows', async () => {
  const { sweep, runs } = await sweepDeps([], [], [], {});
  sweep.claimed = () => Promise.reject(new Error('db down'));
  await assert.rejects(() => sweepReminders(sweep), /db down/);
  assert.deepEqual(runs, ['o1 failed Sweep failed: db down']);
  const later = await sweepDeps([claim(1, 'a', 'o2')], [], [], {});
  later.sweep.tasks = () => Promise.reject(new Error('read failed'));
  await assert.rejects(() => sweepReminders(later.sweep), /read failed/);
  assert.deepEqual(later.runs, ['o2 failed Sweep failed: read failed']);
});

Deno.test('followUpNotification: who to follow up with, the task, a link and its own tag (S-11)', () => {
  const n = followUpNotification(TASK('t1', { waiting_for: 'Anna' }), 'https://app.example');
  assert.deepEqual(n, { title: 'Follow up with Anna', body: 'Task t1', navigate: 'https://app.example/task/t1', tag: 'follow-t1' });
});

Deno.test('dayIn: the calendar day of an instant in a zone', () => {
  assert.equal(dayIn('2027-01-14T23:30:00Z', 'Europe/Warsaw'), '2027-01-15');
  assert.equal(dayIn('2027-01-14T23:30:00Z', 'UTC'), '2027-01-14');
  // Unknown or invalid: Warsaw, like sync.owner_time_zone (review F5).
  assert.equal(dayIn('2027-01-14T23:30:00Z', 'Not/AZone'), '2027-01-15');
  assert.equal(dayIn('2027-01-14T23:30:00Z'), '2027-01-15');
});

Deno.test('sweepReminders: sends a follow-up beside a reminder; skips one no longer due (S-11)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const waiting = { waiting_for: 'Anna', follow_up_on: '2027-01-15' };
  const { sweep, finished, runs, sent } = await sweepDeps(
    [claim(1, 'a', 'o1', 'reminder'), claim(2, 'a', 'o1', 'follow_up'), claim(3, 'b', 'o1', 'follow_up'), claim(4, 'c', 'o1', 'follow_up')],
    [TASK('a', waiting), TASK('b', { waiting_for: null, follow_up_on: null }), TASK('c', { waiting_for: 'Ben', follow_up_on: '2027-01-18' })],
    [phone],
    {},
  );
  assert.deepEqual(await sweepReminders(sweep), { sent: 2, skipped: 2, retry: 0 });
  assert.deepEqual(finished, [
    '1 sent Delivered to 1 of 1 devices',
    '2 sent Delivered to 1 of 1 devices',
    '3 sent Skipped: no longer due (not waiting, or the follow-up moved)',
    '4 sent Skipped: no longer due (not waiting, or the follow-up moved)',
  ]);
  assert.deepEqual(sent.map((r) => r.headers.Topic), ['ra', 'fa'].map((t) => t.padEnd(32, '-')));
  assert.deepEqual(runs, ['o1 ok Sent 2 reminders']);
});

// --- S-22: the wrap-up nudge -------------------------------------------------------------------

const wrapClaim = (id: number, owner = 'o1'): Claim => ({ id, owner_id: owner, task_id: null, kind: 'wrap_up', fire_at: '2027-01-15T16:00:00Z' });

Deno.test('wrapUpNotification: opens Today with the wrap-up, one per day', () => {
  assert.deepEqual(wrapUpNotification('2027-01-15', 'https://app.example'), {
    title: 'Time to wrap up your day',
    body: "See what's done and move the rest to your next work day.",
    navigate: 'https://app.example/?wrapup=1',
    tag: 'wrap-up-2027-01-15',
  });
});

Deno.test('sweepReminders: sends the wrap-up nudge without reading tasks (S-22)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, runs, sent, taskReads } = await sweepDeps([wrapClaim(1)], [], [phone], {});
  assert.deepEqual(await sweepReminders(sweep), { sent: 1, skipped: 0, retry: 0 });
  assert.deepEqual(finished, ['1 sent Delivered to 1 of 1 devices']);
  assert.deepEqual(sent.map((r) => r.headers.Topic), ['w20270115'.padEnd(32, '-')]);
  assert.deepEqual(taskReads, []);
  assert.deepEqual(runs, ['o1 ok Sent 1 reminder']);
});

Deno.test('sweepReminders: skips the wrap-up when the day was wrapped up or marked off since (S-22)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, sent } = await sweepDeps([wrapClaim(1, 'o1'), wrapClaim(2, 'o2')], [], [phone], {}, {
    'o1 2027-01-15': { wrapped: true, dayOff: false },
    'o2 2027-01-15': { wrapped: false, dayOff: true },
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 2, retry: 0 });
  assert.deepEqual(finished, [
    '1 sent Skipped: the day is already wrapped up or off',
    '2 sent Skipped: the day is already wrapped up or off',
  ]);
  assert.equal(sent.length, 0);
});

Deno.test('sweepReminders: a wrap-up no device took is retried; with no devices it is done (S-22)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const failing = await sweepDeps([wrapClaim(1)], [], [phone], { 'https://web.push.apple.com/p': 503 });
  assert.deepEqual(await sweepReminders(failing.sweep), { sent: 0, skipped: 0, retry: 1 });
  assert.deepEqual(failing.finished, ['1 claimed Not delivered (503); will retry']);
  const none = await sweepDeps([wrapClaim(1)], [], [], {});
  assert.deepEqual(await sweepReminders(none.sweep), { sent: 1, skipped: 0, retry: 0 });
  assert.deepEqual(none.finished, ['1 sent No devices: shown on Today only']);
});

Deno.test('sweepReminders: a wrap-up beside a task reminder reads only the task (S-22)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, taskReads } = await sweepDeps([claim(1, 'a'), wrapClaim(2)], [TASK('a')], [phone], {});
  assert.deepEqual(await sweepReminders(sweep), { sent: 2, skipped: 0, retry: 0 });
  assert.deepEqual(taskReads, [['a']]);
});

Deno.test('sweepReminders: a refusal keeps the push service\'s reason', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const refused = { 'https://web.push.apple.com/p': { status: 400, reason: 'BadWebPushTopic' } };
  const { sweep, finished } = await sweepDeps([wrapClaim(1)], [], [phone], refused);
  await sweepReminders(sweep);
  assert.deepEqual(finished, ['1 claimed Not delivered (400 BadWebPushTopic); will retry']);
});

Deno.test('sweepReminders: every kind of notification has a 32-character topic of its own', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const id = '11111111-2222-3333-4444-555555555555';
  const follow: Claim = { ...claim(2, id), kind: 'follow_up' };
  const waiting = TASK(id, { waiting_for: 'Anna', follow_up_on: dayIn(follow.fire_at) });
  const habit: Claim = { id: 5, owner_id: 'o1', task_id: null, habit_id: id, kind: 'habit', fire_at: '2027-01-15T20:00:00Z' };
  const { sweep, sent } = await sweepDeps(
    [claim(1, id), follow, wrapClaim(3), { ...wrapClaim(4), fire_at: '2027-01-16T16:00:00Z' }, habit],
    [waiting],
    [phone],
    {},
    {},
    {},
    { [`${id} 2027-01-15`]: HABIT() },
  );
  await sweepReminders(sweep);
  const topics = sent.map((r) => r.headers.Topic);
  assert.equal(new Set(topics).size, 5);
  for (const topic of topics) assert.match(topic, /^[A-Za-z0-9_-]{32}$/);
});

// --- S-27: the weekly summary ------------------------------------------------------------------

// Sunday 10 Jan 2027, 18:00 in Warsaw: the week of Monday 4 Jan.
const weekClaim = (id: number, owner = 'o1'): Claim => ({ id, owner_id: owner, task_id: null, kind: 'weekly_summary', fire_at: '2027-01-10T17:00:00Z' });
const FIGURES = { week_start: '2027-01-04', completed: 23, planned: { hit: 4, missed: 1 }, slipped_total: 6 };

Deno.test('weekStartOf: the Monday of the week holding a day', () => {
  assert.equal(weekStartOf('2027-01-10'), '2027-01-04');
  assert.equal(weekStartOf('2027-01-04'), '2027-01-04');
  assert.equal(weekStartOf('2027-01-06'), '2027-01-04');
});

Deno.test('weeklyHeadline: done, the plan and slipped tasks; parts without data are left out (S-27)', () => {
  assert.equal(weeklyHeadline(FIGURES), 'Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped');
  assert.equal(weeklyHeadline({ ...FIGURES, planned: { hit: 0, missed: 0 } }), 'Week of 4 Jan: 23 done · 6 slipped');
  assert.equal(weeklyHeadline({ ...FIGURES, slipped_total: 0 }), 'Week of 4 Jan: 23 done · plan hit 4/5 days');
  assert.equal(weeklyHeadline({ week_start: '2027-01-04', completed: 0 }), 'Week of 4 Jan: 0 done');
  assert.equal(weeklyHeadline(null), '0 done');
});

Deno.test('weeklySummaryNotification: the headline, a link to the review, one per week (S-27)', () => {
  assert.deepEqual(weeklySummaryNotification('2027-01-04', FIGURES, 'https://app.example'), {
    title: 'Weekly review',
    body: 'Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped. Review and plan next week.',
    navigate: 'https://app.example/weekly-review',
    tag: 'weekly-review-2027-01-04',
  });
});

Deno.test('sweepReminders: sends the weekly summary from the week\'s figures, without reading tasks (S-27)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, sent, taskReads, runs } = await sweepDeps([weekClaim(1)], [], [phone], {}, {}, {
    'o1 2027-01-04': { finished: false, figures: FIGURES },
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 1, skipped: 0, retry: 0 });
  assert.deepEqual(finished, ['1 sent Delivered to 1 of 1 devices']);
  assert.deepEqual(sent.map((r) => r.headers.Topic), ['s20270104'.padEnd(32, '-')]);
  assert.deepEqual(taskReads, []);
  assert.deepEqual(runs, ['o1 ok Sent 1 reminder']);
});

Deno.test('sweepReminders: skips the weekly summary when the review is finished or missing (S-27)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, sent } = await sweepDeps([weekClaim(1, 'o1'), weekClaim(2, 'o2')], [], [phone], {}, {}, {
    'o1 2027-01-04': { finished: true, figures: FIGURES },
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 2, retry: 0 });
  assert.deepEqual(finished, ['1 sent Skipped: the review is already finished', '2 sent Skipped: no summary for the week']);
  assert.equal(sent.length, 0);
});

Deno.test('sweepReminders: a weekly summary no device took is retried (S-27)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished } = await sweepDeps([weekClaim(1)], [], [phone], { 'https://web.push.apple.com/p': 503 }, {}, {
    'o1 2027-01-04': { finished: false, figures: FIGURES },
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 0, retry: 1 });
  assert.deepEqual(finished, ['1 claimed Not delivered (503); will retry']);
});

// --- S-24: habit reminders ---------------------------------------------------------------------

const HABIT_ID = '24a00000-0000-4000-8000-000000000001';
const HABIT = (over: Partial<HabitState> = {}): HabitState => ({ name: 'Read', due: true, weekly: false, count: 0, target: 1, week_done: 0, quota: 0, ...over });
// Friday 15 Jan 2027, 21:00 in Warsaw.
const habitClaim = (id: number, habit: string | null = HABIT_ID): Claim => ({ id, owner_id: 'o1', task_id: null, habit_id: habit, kind: 'habit', fire_at: '2027-01-15T20:00:00Z' });

Deno.test('habitNotification: the habit\'s name and where it stands; opens Habits, one per habit and day', () => {
  assert.deepEqual(habitNotification(HABIT_ID, '2027-01-15', HABIT(), 'https://app.example'), {
    title: 'Read',
    body: 'Not done yet today',
    navigate: 'https://app.example/habits',
    tag: `habit-${HABIT_ID}-2027-01-15`,
  });
  assert.equal(habitNotification(HABIT_ID, '2027-01-15', HABIT({ target: 8, count: 3 }), '').body, '3 of 8 today');
  assert.equal(habitNotification(HABIT_ID, '2027-01-15', HABIT({ weekly: true, week_done: 2, quota: 3 }), '').body, '2 of 3 this week');
});

Deno.test('sweepReminders: sends a habit still due on its owner\'s day, without reading tasks (S-24)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished, sent, taskReads, runs } = await sweepDeps([habitClaim(1)], [], [phone], {}, {}, {}, {
    [`${HABIT_ID} 2027-01-15`]: HABIT(),
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 1, skipped: 0, retry: 0 });
  assert.deepEqual(finished, ['1 sent Delivered to 1 of 1 devices']);
  assert.deepEqual(sent.map((r) => r.headers.Topic), [`h${HABIT_ID.replace(/-/g, '')}`.slice(0, 32)]);
  assert.deepEqual(taskReads, []);
  assert.deepEqual(runs, ['o1 ok Sent 1 reminder']);
});

Deno.test('sweepReminders: skips a habit done, no longer due or gone since the claim (S-24)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const other = '24a00000-0000-4000-8000-000000000002';
  const { sweep, finished, sent } = await sweepDeps([habitClaim(1), habitClaim(2, other), habitClaim(3, null)], [], [phone], {}, {}, {}, {
    [`${HABIT_ID} 2027-01-15`]: HABIT({ due: false, count: 1 }),
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 3, retry: 0 });
  assert.deepEqual(finished, [
    '1 sent Skipped: the habit is done, not due today, or gone',
    '2 sent Skipped: the habit is done, not due today, or gone',
    '3 sent Skipped: the habit is done, not due today, or gone',
  ]);
  assert.equal(sent.length, 0);
});

Deno.test('sweepReminders: a habit reminder no device took is retried (S-24)', async () => {
  const phone = await device('p', 'https://web.push.apple.com/p');
  const { sweep, finished } = await sweepDeps([habitClaim(1)], [], [phone], { 'https://web.push.apple.com/p': 503 }, {}, {}, {
    [`${HABIT_ID} 2027-01-15`]: HABIT(),
  });
  assert.deepEqual(await sweepReminders(sweep), { sent: 0, skipped: 0, retry: 1 });
  assert.deepEqual(finished, ['1 claimed Not delivered (503); will retry']);
});
