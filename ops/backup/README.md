# Nightly backup

`kairos-backup.sh` backs up the hosted Kairos database once a night on the owner's Raspberry Pi.
Each run:

1. **Dump:** roles, the structure of `auth` and `storage`, the app schema, and data (Supabase CLI `db dump`).
2. **Restore check:** loads the dump into a throwaway `supabase/postgres` container and requires the owner's rows in `auth.users` and `public.owner_settings`. Policies on `auth` and `storage` tables load after the app schema, because the "no tool tokens" policy on `storage.objects` calls `sync.is_tool_token()` (S-18).
3. **Encrypt:** each file with `age` to the owner's public key; plain-text dumps are deleted.
4. **Retention:** keeps the 14 newest nightly folders plus the first folder of each of the 6 newest months.
5. **Attachment files (S-15):** copies the private `attachments` bucket into `$KAIROS_BACKUP_DIR/attachments/files` (rclone over Supabase Storage's S3 endpoint, only changed files). A file deleted from the bucket moves to `attachments/deleted/<YYYY-MM-DD>`, kept 30 days. Then the run requires every file the dumped `storage.objects` lists to be in the mirror.
6. **Offsite copy:** mirrors the encrypted database folders to Google Drive with `rclone sync`, and the attachment folder to an rclone `crypt` remote on Drive (contents and file names encrypted).
7. **Record:** inserts one `public.job_runs` row, `ok` or `failed` with the failing step. Kairos shows a banner on Today when the latest run failed or no run succeeded for 26 hours.

If the database can't be reached, no row can be written; the missing success then shows as overdue.

Backups land in `$KAIROS_BACKUP_DIR/<YYYY-MM-DD>/{roles,platform,schema,data}.sql.age` (Warsaw date). To restore, see [RESTORE.md](RESTORE.md).

On the Pi the attachment files in `attachments/` are not encrypted (they are the owner's own files, as on the owner's devices); the backup folder is readable only by the backup user. The offsite copy is encrypted by rclone `crypt`.

## Attachment files

One-time set-up:

1. Supabase → Storage → S3 Connection: enable it and create an access key. Put the endpoint and the key in `KAIROS_S3_ENDPOINT`, `KAIROS_S3_ACCESS_KEY_ID` and `KAIROS_S3_SECRET_ACCESS_KEY` (see [backup.env.example](backup.env.example)). The key can read every bucket, so it lives only in the Pi's env file.
2. Create a Drive folder remote (or reuse the backup's), then an rclone `crypt` remote over a folder in it (`rclone config` → `crypt`, filename encryption `standard`). Keep both passwords with the age key in the password manager: without them the offsite copy can't be read. Set `KAIROS_ATTACHMENTS_REMOTE` to the crypt remote, e.g. `kairos-attachments-crypt:`.

The four files are separate dumps taken a few seconds apart, not one snapshot. For one owner that is fine: the restore check loads all four together and requires every task row that existed just before the data dump, so a run only counts as ok when the set restores and holds the tasks. Avoid applying migrations during the 03:00 run.

## Requirements

Debian-based Linux (Raspberry Pi OS 64-bit) or similar with: `bash`, Docker, Node ≥ 22 (for `npx supabase`), `psql` (`postgresql-client`), `age`, `rclone`. The restore check pulls a ~1.6 GB image once and needs a few minutes per run.

## Settings

All configuration is environment variables; see [backup.env.example](backup.env.example). Secrets (database password, rclone token) live only in the Pi's env file and rclone config — never in git, never with `EXPO_PUBLIC_`.

## Hardening

The systemd unit gives the job a private `/tmp` (plain-text dumps never outlive the run, even after a crash) and a read-only system apart from `/var/backups/kairos`, the backup user's home and the Docker socket. If you change `KAIROS_BACKUP_DIR` or the user's home, update `ReadWritePaths=` in `kairos-backup.service` too. The backup user is in the `docker` group, which is root-equivalent: the hardening limits accidents, not an attacker with that account.

## Testing on the Mac

`sh ops/backup/test/run-tests.sh` runs the script in a Debian container that mirrors the Pi, against the local stack (`npm run db:start`, seeded owner): shellcheck, the failure cases (including an unreachable bucket and a mirror missing a file), a full successful run with local mirrors and decryption, and retention pruning. A local folder stands in for the bucket (fake S3), filled with a file for every attachment object in the local database. It leaves `ok` and `failed` rows in the local `job_runs`; the newest is `ok`.

## Raspberry Pi setup

One-time Pi steps: `context/changes/job-heartbeat-and-backup/setup.md` (moves to `context/archive/` when the change is archived). Units: [systemd/](systemd/).
