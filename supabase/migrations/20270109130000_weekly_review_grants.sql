-- S-27 review fix (F1): weekly_reviews gets column grants like every other synced table
-- (goals, ready_by_shares, time_entries). With the table-wide grants Supabase gives, an owner
-- JWT could PATCH /rest/v1/weekly_reviews directly and set the server's fields (summary text,
-- figures, status, attempts) or move opened_at / finished_at, skipping
-- sync.apply_weekly_review_change (the AI never writes a review; the first write wins).
-- The API roles may now read, and write only what the sync function writes. The server's job
-- and function (security definer / service role) are unaffected. owner_id is granted on insert
-- because the sync function names it; RLS still requires it to be the caller.

revoke all on public.weekly_reviews from anon, authenticated;
grant select on public.weekly_reviews to authenticated;
grant insert (id, owner_id, week_start, opened_at, finished_at, field_edited_at, field_source) on public.weekly_reviews to authenticated;
grant update (opened_at, finished_at, field_edited_at, field_source) on public.weekly_reviews to authenticated;
