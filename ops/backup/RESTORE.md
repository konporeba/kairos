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

Supabase's restore order: roles, schema, then data with triggers paused. `platform.sql` is only needed when the target's `auth` or `storage` structure is older than the source's (the throwaway check uses it); a running project or the local stack has its own.

```sh
docker run --rm -i --network host -v "$PWD:/r:ro" public.ecr.aws/supabase/postgres:17.12.0.006 \
  psql "$TARGET" --single-transaction -v ON_ERROR_STOP=1 \
  -f /r/roles.sql -f /r/schema.sql -c 'SET session_replication_role = replica' -f /r/data.sql
```

On a Mac with the local stack, replace `127.0.0.1` in `$TARGET` with `host.docker.internal`.

## 4. Check

- Row counts match expectations: `select count(*) from auth.users; select count(*) from public.owner_settings;` (and later tables).
- Sign in to Kairos against the target with the owner's normal password (passwords are restored with `auth.users`).
- For a real recovery: point the app's `.env` and the Pi's `KAIROS_DB_URL` at the new project, then redeploy.

Delete `~/kairos-restore` (it holds plain-text data) when done.
