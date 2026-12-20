---
change_id: recurring-and-reminders
title: Recurring tasks and reminders on iPhone and web (S-10)
status: implementing
created: 2026-12-20
updated: 2026-12-20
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
