-- Guard: every table in schema `public` must have row-level security enabled, and every
-- view in `public` must be security_invoker (views otherwise bypass RLS as their owner).
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

select is_empty(
  $$ select tablename from pg_tables where schemaname = 'public' and not rowsecurity $$,
  'every table in public has row-level security enabled'
);

select is_empty(
  $$ select c.relname
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('v', 'm')
       and not coalesce(
         'security_invoker=true' = any (c.reloptions) or 'security_invoker=on' = any (c.reloptions),
         false
       ) $$,
  'every view in public is security_invoker (materialized views are not allowed)'
);

select * from finish();
rollback;
