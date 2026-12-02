-- Peekaboo: accounts, members, card sets, cards and the answer log.
--
-- One account = one kid. Creating an account needs an invite code that we
-- generate in the backend (signup_codes). The account's owner invites family
-- members by email; they join automatically when they sign in with that email.
-- Every row belongs to an account and is visible only to that account's members.
--
-- Sync model (client side): devices upsert their changes and fetch rows whose
-- synced_at is newer than their last sync. card_sets / cards / accounts use
-- "latest edit wins" by updated_at; deletes are soft (deleted_at) so they reach
-- other devices. Answers (reviews) are insert-only, so devices never overwrite
-- each other; per-card stats are computed from them (card_stats).

-- ---------------------------------------------------------------- tables

create table public.signup_codes (                 -- account-creation codes; backend only
  code        text primary key check (code = upper(code)),   -- e.g. 7F3A-91C2-E04B
  note        text,                                          -- who it's for
  max_uses    int  not null default 1 check (max_uses > 0),
  uses        int  not null default 0,
  expires_at  timestamptz,                                   -- null = never expires
  created_at  timestamptz not null default now()
);

create table public.accounts (                     -- one per kid
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(name) between 1 and 50),
  signup_code  text references public.signup_codes (code),
  settings     jsonb not null default '{}'::jsonb,           -- font, 田字格 grid, round length, split option
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now()
);

create table public.account_members (              -- who can open the account
  account_id  uuid not null references public.accounts (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  email       text,                                          -- sign-in email, shown in the members list
  role        text not null default 'member' check (role in ('owner', 'member')),
  joined_at   timestamptz not null default now(),
  primary key (account_id, user_id)
);

create table public.account_invites (              -- pending; accepted when that email signs in
  account_id  uuid not null references public.accounts (id) on delete cascade,
  email       text not null check (email = lower(email) and position('@' in email) > 1),
  invited_by  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (account_id, email)
);

create table public.card_sets (
  id          uuid primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 100),
  created_at  timestamptz not null,
  updated_at  timestamptz not null,                -- edit time on the device; latest edit wins
  deleted_at  timestamptz,                         -- deletion marker so deletes reach other devices
  synced_at   timestamptz not null default now()   -- server time; devices fetch rows newer than their last sync
);

create table public.cards (
  id          uuid primary key,
  account_id  uuid not null references public.accounts (id) on delete cascade,
  set_id      uuid not null references public.card_sets (id) on delete cascade,
  text        text not null check (char_length(text) between 1 and 60),
  added_at    timestamptz not null,
  progress_reset_at timestamptz,                   -- "Reset progress": earlier answers stop counting
  updated_at  timestamptz not null,
  deleted_at  timestamptz,
  synced_at   timestamptz not null default now()
);

create table public.reviews (                      -- one row per answer; never overwritten
  id           uuid primary key,
  account_id   uuid not null references public.accounts (id) on delete cascade,
  card_id      uuid not null references public.cards (id) on delete cascade,
  ok           boolean not null,
  reviewed_at  timestamptz not null,
  synced_at    timestamptz not null default now()
);

create index on public.account_members (user_id);
create index on public.account_invites (email);
create index on public.card_sets (account_id, synced_at);
create index on public.cards (account_id, synced_at);
create index on public.cards (set_id);
create index on public.reviews (account_id, synced_at);
create index on public.reviews (card_id, reviewed_at desc);

-- Per-card stats from the answer log (answers since the card's last progress reset);
-- security_invoker so it obeys the row rules below.
create view public.card_stats with (security_invoker = true) as
select r.card_id,
       count(*)::int                      as seen,
       count(*) filter (where r.ok)::int  as correct,
       max(r.reviewed_at)                 as last_seen,
       (array_agg(r.ok order by r.reviewed_at desc))[1:20] as recent   -- newest first
from public.reviews r
join public.cards c on c.id = r.card_id
where c.progress_reset_at is null or r.reviewed_at > c.progress_reset_at
group by r.card_id;

-- ---------------------------------------------------------------- sync stamps

-- Server stamps synced_at; an older edit arriving late never overwrites a newer one.
create function public.peekaboo_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Nested on purpose: reviews (insert-only) have no updated_at, and plpgsql
  -- doesn't short-circuit "and", so the column must only be read on UPDATE.
  if tg_op = 'UPDATE' then
    if new.updated_at < old.updated_at then
      return null;
    end if;
  end if;
  new.synced_at := now();
  return new;
end $$;

create trigger stamp before insert or update on public.accounts  for each row execute function public.peekaboo_stamp();
create trigger stamp before insert or update on public.card_sets for each row execute function public.peekaboo_stamp();
create trigger stamp before insert or update on public.cards     for each row execute function public.peekaboo_stamp();
create trigger stamp before insert            on public.reviews   for each row execute function public.peekaboo_stamp();

-- ---------------------------------------------------------------- functions

-- Membership checks used by the row rules (security definer: no recursion through RLS).
create function public.is_member(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.account_members
                 where account_id = aid and user_id = (select auth.uid()))
$$;

create function public.is_owner(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.account_members
                 where account_id = aid and user_id = (select auth.uid()) and role = 'owner')
$$;

-- Create an account with an invite code (one use); the caller becomes its owner.
create function public.create_account(name text, invite_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  aid  uuid;
  used text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update public.signup_codes
     set uses = uses + 1
   where code = upper(trim(invite_code))
     and uses < max_uses
     and (expires_at is null or expires_at > now())
  returning code into used;
  if used is null then raise exception 'invalid or used invite code'; end if;
  insert into public.accounts (name, signup_code) values (create_account.name, used) returning id into aid;
  insert into public.account_members (account_id, user_id, email, role)
    values (aid, auth.uid(), lower((select auth.jwt()) ->> 'email'), 'owner');
  return aid;
end $$;

-- Called after sign-in: join every account that invited this (verified) email.
create function public.accept_invites()
returns setof uuid language plpgsql security definer set search_path = '' as $$
declare
  my_email text := lower((select auth.jwt()) ->> 'email');
  aid      uuid;
begin
  if auth.uid() is null or my_email is null then return; end if;
  for aid in delete from public.account_invites where email = my_email returning account_id loop
    insert into public.account_members (account_id, user_id, email)
      values (aid, auth.uid(), my_email) on conflict do nothing;
    return next aid;
  end loop;
end $$;

-- Backend only (Supabase SQL editor): make n invite codes, e.g.
--   select * from public.generate_signup_codes(3, 'cousins', 1, now() + interval '30 days');
create function public.generate_signup_codes(
  n int default 1, note text default null, max_uses int default 1, expires_at timestamptz default null)
returns setof text language plpgsql set search_path = '' as $$
declare c text;
begin
  for i in 1..n loop
    c := upper(substr(md5(gen_random_uuid()::text), 1, 12));
    c := substr(c, 1, 4) || '-' || substr(c, 5, 4) || '-' || substr(c, 9, 4);
    insert into public.signup_codes (code, note, max_uses, expires_at)
      values (c, generate_signup_codes.note, generate_signup_codes.max_uses, generate_signup_codes.expires_at);
    return next c;
  end loop;
end $$;

revoke execute on function public.is_member(uuid), public.is_owner(uuid),
  public.create_account(text, text), public.accept_invites() from public, anon;
grant execute on function public.is_member(uuid), public.is_owner(uuid),
  public.create_account(text, text), public.accept_invites() to authenticated;
revoke execute on function public.generate_signup_codes(int, text, int, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------- row level security

alter table public.signup_codes    enable row level security;   -- no policies: backend only
alter table public.accounts        enable row level security;
alter table public.account_members enable row level security;
alter table public.account_invites enable row level security;
alter table public.card_sets       enable row level security;
alter table public.cards           enable row level security;
alter table public.reviews         enable row level security;

-- Accounts: members read and edit (name, settings); only the owner deletes.
-- New accounts only through create_account().
create policy members on public.accounts for select to authenticated using (public.is_member(id));
create policy members_update on public.accounts for update to authenticated
  using (public.is_member(id)) with check (public.is_member(id));
create policy owner_deletes on public.accounts for delete to authenticated using (public.is_owner(id));

-- Members: everyone in the account sees who's in it; members can leave;
-- the owner can remove others (but not themselves).
create policy members on public.account_members for select to authenticated using (public.is_member(account_id));
create policy leave_or_owner_removes on public.account_members for delete to authenticated
  using ((user_id = (select auth.uid()) and role <> 'owner')
      or (public.is_owner(account_id) and user_id <> (select auth.uid())));

-- Invites: only the owner creates, sees and cancels them.
create policy owner_manages on public.account_invites for all to authenticated
  using (public.is_owner(account_id))
  with check (public.is_owner(account_id) and invited_by = (select auth.uid()));

-- Card sets, cards, answers: any member.
create policy members on public.card_sets for all to authenticated
  using (public.is_member(account_id)) with check (public.is_member(account_id));
create policy members on public.cards for all to authenticated
  using (public.is_member(account_id))
  with check (public.is_member(account_id) and exists (
    select 1 from public.card_sets s where s.id = set_id and s.account_id = cards.account_id));
create policy members_read on public.reviews for select to authenticated using (public.is_member(account_id));
create policy members_insert on public.reviews for insert to authenticated
  with check (public.is_member(account_id) and exists (
    select 1 from public.cards c where c.id = card_id and c.account_id = reviews.account_id));
