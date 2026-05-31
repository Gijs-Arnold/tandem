create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  avatar_emoji text not null default '🌤️',
  has_cycle boolean not null default true,
  cycle_sharing_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.partnerships (
  id uuid primary key default gen_random_uuid(),
  user_one uuid not null references auth.users (id) on delete cascade,
  user_two uuid not null references auth.users (id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'ended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint different_users check (user_one <> user_two)
);

create unique index partnerships_unique_pair
  on public.partnerships (least(user_one, user_two), greatest(user_one, user_two))
  where status = 'active';

create table public.invite_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  creator_id uuid not null references auth.users (id) on delete cascade,
  used_by uuid references auth.users (id) on delete set null,
  used_at timestamptz,
  expires_at timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now(),
  constraint invite_not_self check (used_by is null or used_by <> creator_id)
);

create table public.daily_checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  date_key date not null,
  timezone text not null,
  mood_value int not null check (mood_value between 1 and 5),
  energy_value int not null check (energy_value between 1 and 5),
  emoji text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, date_key)
);

create table public.cycle_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  date_key date not null,
  period_today boolean not null default false,
  symptoms text[] not null default '{}',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, date_key)
);

create table public.daily_messages (
  id uuid primary key default gen_random_uuid(),
  partnership_id uuid not null references public.partnerships (id) on delete cascade,
  date_key date not null,
  sender_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table public.message_reactions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.daily_messages (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  emoji text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (message_id, user_id)
);

create or replace function public.is_partner_with(target_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.partnerships p
    where p.status = 'active'
      and (
        (p.user_one = auth.uid() and p.user_two = target_user)
        or
        (p.user_two = auth.uid() and p.user_one = target_user)
      )
  );
$$;

create or replace function public.can_access_partnership(target_partnership uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.partnerships p
    where p.id = target_partnership
      and p.status = 'active'
      and auth.uid() in (p.user_one, p.user_two)
  );
$$;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger partnerships_set_updated_at
before update on public.partnerships
for each row execute function public.set_updated_at();

create trigger daily_checkins_set_updated_at
before update on public.daily_checkins
for each row execute function public.set_updated_at();

create trigger cycle_entries_set_updated_at
before update on public.cycle_entries
for each row execute function public.set_updated_at();

create trigger daily_messages_set_updated_at
before update on public.daily_messages
for each row execute function public.set_updated_at();

create trigger message_reactions_set_updated_at
before update on public.message_reactions
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.partnerships enable row level security;
alter table public.invite_codes enable row level security;
alter table public.daily_checkins enable row level security;
alter table public.cycle_entries enable row level security;
alter table public.daily_messages enable row level security;
alter table public.message_reactions enable row level security;

create policy "profiles are visible to self and partner"
on public.profiles for select
using (id = auth.uid() or public.is_partner_with(id));

create policy "users create own profile"
on public.profiles for insert
with check (id = auth.uid());

create policy "users update own profile"
on public.profiles for update
using (id = auth.uid())
with check (id = auth.uid());

create policy "partnerships visible to members"
on public.partnerships for select
using (auth.uid() in (user_one, user_two));

create policy "users can create partnership containing self"
on public.partnerships for insert
with check (auth.uid() in (user_one, user_two));

create policy "invite codes visible to creator or unused invitee"
on public.invite_codes for select
using (
  creator_id = auth.uid()
  or used_by = auth.uid()
  or (used_by is null and expires_at > now())
);

create policy "users create own invite codes"
on public.invite_codes for insert
with check (creator_id = auth.uid() and used_by is null);

create policy "unused invite codes can be claimed"
on public.invite_codes for update
using (used_by is null and expires_at > now())
with check (used_by = auth.uid() and used_at is not null);

create policy "checkins visible to self and partner"
on public.daily_checkins for select
using (user_id = auth.uid() or public.is_partner_with(user_id));

create policy "users create own checkins"
on public.daily_checkins for insert
with check (user_id = auth.uid());

create policy "users update own checkins"
on public.daily_checkins for update
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "cycle entries visible by sharing setting"
on public.cycle_entries for select
using (
  user_id = auth.uid()
  or (
    public.is_partner_with(user_id)
    and exists (
      select 1
      from public.profiles p
      where p.id = cycle_entries.user_id
        and p.has_cycle = true
        and p.cycle_sharing_enabled = true
    )
  )
);

create policy "users create own cycle entries"
on public.cycle_entries for insert
with check (user_id = auth.uid());

create policy "users update own cycle entries"
on public.cycle_entries for update
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "daily messages visible to partnership members"
on public.daily_messages for select
using (public.can_access_partnership(partnership_id));

create policy "partnership members create daily messages"
on public.daily_messages for insert
with check (
  sender_id = auth.uid()
  and public.can_access_partnership(partnership_id)
);

create policy "users update own messages"
on public.daily_messages for update
using (sender_id = auth.uid())
with check (sender_id = auth.uid());

create policy "reactions visible to message readers"
on public.message_reactions for select
using (
  exists (
    select 1
    from public.daily_messages m
    where m.id = message_reactions.message_id
      and public.can_access_partnership(m.partnership_id)
  )
);

create policy "users react to partner messages"
on public.message_reactions for insert
with check (
  user_id = auth.uid()
  and exists (
    select 1
    from public.daily_messages m
    where m.id = message_reactions.message_id
      and m.sender_id <> auth.uid()
      and public.can_access_partnership(m.partnership_id)
  )
);

create policy "users update own reactions"
on public.message_reactions for update
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "users delete own reactions"
on public.message_reactions for delete
using (user_id = auth.uid());
