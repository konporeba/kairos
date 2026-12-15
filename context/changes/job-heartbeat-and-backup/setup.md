# Job heartbeat and nightly backup — operator setup

Steps a human runs once. No secrets belong in this file or in git.

## 1. Hosted database (once, after the PR merges)

The `job_runs` table must exist in the hosted project before the Pi's first run:

Run from the repo root on a checkout that has `supabase/migrations/20261214180000_job_runs.sql` (this branch, or `main` after merging). Supabase CLI v3 targets the local database unless `--remote` is given:

```sh
npx supabase db push --remote --dry-run   # should list only 20261214180000_job_runs.sql
npx supabase db push --remote             # asks for the database password (password manager)
```

Check in the dashboard (Table Editor) that `job_runs` exists with RLS enabled and one select policy. Until the first backup succeeds, Kairos on the iPhone shows "Nightly backup has never run" — expected.

## 2. Raspberry Pi packages (64-bit Raspberry Pi OS)

```sh
uname -m                      # must print aarch64 (the restore-check image is 64-bit only)
sudo apt update
sudo apt install -y git age rclone postgresql-client
curl -fsSL https://get.docker.com | sudo sh     # Docker's official installer
# Node 22 (for npx supabase), system-wide from NodeSource: https://github.com/nodesource/distributions
# Not nvm: systemd runs the job without your shell profile, so an nvm-installed npx isn't on its PATH.
```

Free disk: about 3 GB for the images plus backups.

## 3. Backup user and code

```sh
sudo useradd --system --create-home --shell /usr/sbin/nologin kairos-backup
sudo usermod -aG docker kairos-backup
sudo git clone https://github.com/konporeba/kairos.git /opt/kairos
sudo mkdir -p /var/backups/kairos /etc/kairos
sudo chown kairos-backup:kairos-backup /var/backups/kairos
```

If the repo is private, clone with `gh repo clone` or a read-only token, or copy only `ops/backup/` to `/opt/kairos/ops/backup/` with `scp`. Update later with `sudo git -C /opt/kairos pull`.

## 4. Encryption key (age)

On your Mac or the Pi:

```sh
age-keygen -o kairos-backup-key.txt
```

- Save the **whole file** (it contains `AGE-SECRET-KEY-…`) in your password manager, then delete the file. Without it no backup can be read; losing it loses every backup.
- Copy the **public key** line (`# public key: age1…`) — it goes into the env file below. The Pi never holds the private key.

## 5. Google Drive (rclone)

As the backup user, create a Drive remote named `gdrive` (the browser sign-in step can be done on another machine — rclone explains `rclone authorize` during setup):

```sh
sudo -u kairos-backup -H rclone config
# n (new remote) → name: gdrive → storage: drive → scope: drive.file (only files rclone creates)
sudo -u kairos-backup -H rclone mkdir gdrive:kairos-backups
```

## 6. Settings

```sh
sudo cp /opt/kairos/ops/backup/backup.env.example /etc/kairos/backup.env
sudo chown root:kairos-backup /etc/kairos/backup.env
sudo chmod 640 /etc/kairos/backup.env
sudo nano /etc/kairos/backup.env
```

Fill in:
- `KAIROS_DB_URL` — Supabase → **Connect** → **Session pooler** string, with the database password from the password manager.
- `KAIROS_OWNER_ID` — in the SQL editor: `select id from auth.users where email = '<owner email>';`
- `KAIROS_AGE_RECIPIENT` — the `age1…` public key.
- `KAIROS_RCLONE_REMOTE=gdrive:kairos-backups`
- `KAIROS_PG_IMAGE` — only if Supabase → **Settings → Infrastructure** shows a Postgres version other than 17.

## 7. Timer and first run

```sh
sudo cp /opt/kairos/ops/backup/systemd/kairos-backup.{service,timer} /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/kairos-backup.service /etc/systemd/system/kairos-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now kairos-backup.timer
sudo systemctl start kairos-backup.service      # first run now; takes a few minutes (image download)
journalctl -u kairos-backup -e                   # ends with "backup <date> ok"
systemctl list-timers kairos-backup.timer        # next run 03:00
```

Then check: `/var/backups/kairos/<date>/` and Drive's `kairos-backups/<date>/` each hold four `.age` files, and Kairos → Account shows **Nightly backup — OK**.

## Troubleshooting

- `failed during: dump` — connection string or password wrong, or the Pi has no route to the pooler.
- `failed during: restore check` — see the journal for the SQL error; often a Postgres version mismatch (`KAIROS_PG_IMAGE`).
- `failed during: offsite copy` — rclone token expired: `sudo -u kairos-backup -H rclone config reconnect gdrive:`.
- Nothing recorded and Kairos says overdue — the timer didn't run or the database was unreachable: `systemctl status kairos-backup.timer`, `journalctl -u kairos-backup`.
