---
change_id: recurring-and-reminders
title: Recurring tasks and reminders on iPhone and web (S-10)
status: archived
created: 2026-12-20
updated: 2026-12-20
archived_at: 2026-12-20T17:02:47Z
---

## Notes

Roadmap S-10 (FR-012): the owner can set recurring tasks and reminders that notify on iPhone and web.

Owner decisions (2026-12-20, planning):
- **Push channel and order:** the push channel is built first, ending with a test notification on the iPhone in production; this checks EU delivery (roadmap question 6) on day one.
- **Repeat mode:** each task repeats from its due date (the default) or from when it was completed.
- **Late completion:** completing late puts the next copy on the next future occurrence.
- **Missed copies:** they roll over and count as postponements like any other task.
- **Next copy:** completing creates a new task row; it is created on the device, in the same step as the completion.
- **Repeat rules:** the common set, stored as an RRULE subset and computed by our own module.
- **Reminder choices:**
  - tasks with no time: on the day or N days before, at a chosen time (default 09:00);
  - timed tasks: at the time, or 5/15/30 min, 1 h or 1 day before;
  - up to 3 reminders per task.
- **Time zone:** the time zone in owner settings decides when reminders fire; the device offers to update it.
- **Devices:** every subscribed device gets every reminder.
- **Fallback:** a "Due now" strip on Today.
- **Quick add:** the capture parser understands repeats and reminders; the AI never sets them.
- **Calendar:** shows future occurrences read-only; the week plan does not.

Implementation notes (phase 1):
- Push library: none. `@pushforge/builder` sends only the legacy `aesgcm` encoding (Safari/iOS need `aes128gcm`), so Web Push is implemented on Web Crypto in `supabase/functions/_shared/webpush.ts` (RFC 8291 + RFC 8292), tested by decrypting as a browser would. Verified on the local edge runtime.
- VAPID public key: not a build-time setting. The device asks `send-reminders` (`{publicKey:true}`), which derives it from the `VAPID_PRIVATE_JWK` secret, so the owner sets only `VAPID_PRIVATE_JWK` and `VAPID_SUBJECT` (`npm run vapid-keys`).
- Permission: the tap calls `Notification.requestPermission()` first, then subscribes; the public key is prefetched on app open so the tap waits on no network call.

Implementation notes (phase 2):
- End-to-end checked on the local stack: the `reminders` cron job claimed a due reminder, called `send-reminders` through pg_net, and the sweep marked it sent and wrote the `job_runs` row.
- Two overlapping sender calls cannot send one reminder twice: `take_reminder_claims()` hands each claim to one caller.

Implementation notes (phase 3):
- `repeat_of` has no foreign key (like `parent_id`): rows from different devices arrive in any order, and a key failure would quarantine the copy.
- A duplicate copy (two devices completed the same task offline) is skipped with `insert … on conflict do nothing` on the partial unique index, so it never reaches "couldn't sync". Subtask copies carry `repeat_of` (their original subtask), so they are de-duplicated the same way.
- The copy keeps who set each sorted value: list, tags, keywords, priority and duration the AI set go in a second change with `source: 'ai'` (the threshold learning counts the owner's corrections of AI values). The server skips such an AI change for a missing row (the skipped duplicate) instead of refusing it.
- A copy is stored as already sorted (`ai_sorted_at` set on insert), and the device does not call AI sorting for it.
- Order: the copy's changes first, then the completion, stored together before one sync. If the app stops in between, completing again finds the copy and adds none.
- "Today" for the next due date is the device's day (like capture), not `owner_settings.time_zone`.

Implementation notes (phase 4):
- A bare adverb ("daily", "weekly", "monthly", "yearly", "annually") counts as a repeat only at the end of the line (only understood words after it): "Pay rent monthly" repeats, "write monthly report" stays a title. "every …" phrases repeat anywhere.
- Extra phrases beyond the plan: "every other day/week/month/year", "annually", "remind me …". Several reminders can be written (up to 3).
- "remind 1d" on a task with no time becomes "1 day before at 09:00".
- The Calendar's day model gained an `occurrence` block (timed) and an `upcoming` list (all day), not a `CalendarItem` type (the code has `Block`). They are added after the preview placement, so they never take a planned task's gap.

Rollout (2026-12-20, owner's go-ahead in chat):
- Production migrations 20261225090000–20261226090000 applied; `send-reminders` deployed; `VAPID_PRIVATE_JWK` and `VAPID_SUBJECT` set (subject is the app URL, not an email, since it is sent to the push services); Vault `kairos_send_reminders_url` created. Web deployed by CI at 9dd7f0a.
- First production heartbeat: ok at 14:50 UTC; cron runs every minute without errors.

Review fixes (2026-12-20, `reviews/impl-review.md`):
- Removing this device also unsubscribes the browser, and opening the app no longer saves an unchanged subscription again, so a removed device stays removed. The public key is fetched at most once a day.
- A repeat copy keeps every subtask, including ones done more than 7 days earlier: the server copies any subtask the device no longer had (`sync.copy_missing_subtasks`).
- The server skips an AI change for a missing row only when it carries sorting fields alone.
- The `reminders` job deletes cron run history older than 7 days (about 1,440 rows a day otherwise).
- A sweep that crashes, or that reaches only some devices, writes a failed `job_runs` row.
- "Repeat from completion" works for weekly and monthly repeats (the day is dropped); "Ends on" shows the saved end date; repeating tasks use 🔁 so they no longer look like the postpone badge.
- "Due now" starts the day at midnight in the owner's time zone.
- Reminders at the owner's own time: "7:30", "6pm" or "2 days before at 18:00".
- Accepted as they are: a device that keeps failing is not removed automatically (the device list shows its failures and Remove); sorting values copied onto a repeat copy are not logged in `ai_changes`, because they repeat earlier AI decisions rather than make new ones; a failed send stays `claimed` so the next sweep retries it.
