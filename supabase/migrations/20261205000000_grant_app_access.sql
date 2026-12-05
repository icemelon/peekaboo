-- Table privileges for the app's signed-in users.
--
-- The hosted project does not grant table access to the API roles by default,
-- so grant exactly what the app uses to `authenticated` (row-level security
-- still decides which rows each person can see). Nothing is granted to `anon`
-- (signed-out visitors), and signup_codes stays backend-only. The functions'
-- EXECUTE grants are in the init migration.

grant usage on schema public to authenticated;

grant select, update, delete    on public.accounts        to authenticated;  -- rename/settings; owner deletes
grant select, delete            on public.account_members to authenticated;  -- list; leave / remove (joins via functions)
grant select, insert, delete    on public.account_invites to authenticated;  -- owner invites / cancels
grant select, insert, update    on public.card_sets       to authenticated;  -- upsert (deletes are soft)
grant select, insert, update    on public.cards           to authenticated;  -- upsert (deletes are soft)
grant select, insert            on public.reviews         to authenticated;  -- answers are insert-only
grant select                    on public.card_stats      to authenticated;
