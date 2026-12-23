# Restoring a Kairos backup

Use this to recover data, and once a month as a drill. You need: the dated backup folder (on the Pi in `$KAIROS_BACKUP_DIR`, or in Google Drive under the rclone folder), the age private key from the password manager, Docker, and the Supabase CLI.

## 1. Fetch and decrypt

```sh
mkdir -p ~/kairos-restore && cd ~/kairos-restore
# Copy the four .age files of the chosen date here (from the Pi with scp, or download from Drive).
# Save the private key from the password manager to key.txt (chmod 600), and delete it afterwards.
for f in roles platform schema data; do age -d -i key.txt -o "$f.sql" "$f.sql.age"; done
```

## 2. Choose a target

- **Real recovery:** a new, empty Supabase project (Frankfurt). Its connection string (session pooler) is `$TARGET`.
- **Drill:** the local stack. Reset it, then empty it so the backup's own schema and owner can load:

  ```sh
  npm run db:reset
  docker exec -i supabase_db_kairos psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
  delete from auth.users;
  drop schema public cascade;
  create schema public;
  grant usage on schema public to anon, authenticated, service_role;
  SQL
  TARGET=postgresql://postgres:postgres@127.0.0.1:55322/postgres
  ```

## 3. Restore

Supabase's restore order: roles, schema, then data with triggers paused. `platform.sql` is only needed when the target's `auth` or `storage` structure is older than the source's (the nightly restore check uses it); a running project or the local stack has its own.

First drop the data file's empty `COPY` blocks: `COPY` needs write access even with no rows, and the `postgres` role may not write Supabase's own `storage` tables (the 2026-12-14 drill failed on `storage.buckets_vectors` until this was added):

```sh
awk '/^COPY /{buf=$0 "\n"; n=0; inblk=1; next}
     inblk && /^\\\.$/{ if (n>0) printf "%s%s\n", buf, $0; inblk=0; next}
     inblk{buf=buf $0 "\n"; n++; next}
     {print}' data.sql > data-restore.sql
```

Then load everything in one transaction:

```sh
docker run --rm -i -v "$PWD:/r:ro" public.ecr.aws/supabase/postgres:17.12.0.006 \
  psql "$TARGET" --single-transaction -v ON_ERROR_STOP=1 \
  -f /r/roles.sql -f /r/schema.sql -c 'SET session_replication_role = replica' -f /r/data-restore.sql
```

On a Mac with the local stack, use `host.docker.internal` instead of `127.0.0.1` in `$TARGET`. `storage.objects` has rows since S-15: if the load fails on a `storage` block, load that block as a role that owns `storage` (locally `supabase_admin`).

`schema.sql` doesn't hold the policies on `storage.objects` (the owner's attachment policies and "no tool tokens"); they are in `platform.sql`. On a new project, load them after the data:

```sh
grep '^CREATE POLICY ' platform.sql > platform-policies.sql
docker run --rm -i -v "$PWD:/r:ro" public.ecr.aws/supabase/postgres:17.12.0.006 \
  psql "$TARGET" --single-transaction -v ON_ERROR_STOP=1 -f /r/platform-policies.sql
```

(A policy that already exists, as in the local drill, fails with "already exists": skip this step there.)

## 4. Restore attachment files (S-15)

The files are not in the database dump. Copy them back into the `attachments` bucket after the database restore, from the Pi's mirror (`$KAIROS_BACKUP_DIR/attachments/files`) or from the encrypted Drive copy (`$KAIROS_ATTACHMENTS_REMOTE/files`, which needs the crypt passwords). The target's S3 keys go in the environment, never on the command line:

```sh
export RCLONE_CONFIG_TARGET_TYPE=s3 RCLONE_CONFIG_TARGET_PROVIDER=Other RCLONE_CONFIG_TARGET_FORCE_PATH_STYLE=true \
  RCLONE_CONFIG_TARGET_ENDPOINT=https://<new-project-ref>.supabase.co/storage/v1/s3 RCLONE_CONFIG_TARGET_REGION=<region> \
  RCLONE_CONFIG_TARGET_ACCESS_KEY_ID=<key id> RCLONE_CONFIG_TARGET_SECRET_ACCESS_KEY=<secret>
rclone copy /var/backups/kairos/attachments/files target:attachments
```

The bucket's `storage.objects` rows came back with the data, and an upload through S3 writes them again, so the paths line up. A file deleted in the last 30 days can be fetched from `attachments/deleted/<date>` if it is needed again.

Drill (local stack, `npm run db:start`): copy one file from the mirror to the local bucket (endpoint `http://127.0.0.1:55321/storage/v1/s3`, the local S3 keys from `npx supabase status`), then open it from its task in the app.

## 5. Check

- Row counts match expectations: `select count(*) from auth.users; select count(*) from public.owner_settings;` (and later tables).
- Attachments open from their tasks; `select count(*) from storage.objects where bucket_id = 'attachments'` matches the mirror's file count.
- Sign in to Kairos against the target with the owner's normal password (passwords are restored with `auth.users`).
- For a real recovery: point the app's `.env` and the Pi's `KAIROS_DB_URL` at the new project, then redeploy.

Delete `~/kairos-restore` (it holds plain-text data) when done.
