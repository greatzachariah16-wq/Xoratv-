create table if not exists public.xora_support_tickets (
  id text primary key,
  user_id uuid not null references public.xora_auth_accounts(id) on delete cascade,
  email text,
  display_name text,
  username text,
  category text not null check (category in ('technical','account','billing','report','privacy','feedback','other')),
  subject text not null,
  message text not null,
  status text not null default 'open' check (status in ('open','pending','resolved','closed')),
  priority text not null default 'normal' check (priority in ('normal','high')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  replies jsonb not null default '[]'::jsonb,
  context jsonb not null default '{}'::jsonb
);

create index if not exists xora_support_tickets_created_at_idx
  on public.xora_support_tickets (created_at desc);
create index if not exists xora_support_tickets_user_id_idx
  on public.xora_support_tickets (user_id, created_at desc);

create table if not exists public.xora_notifications (
  id text primary key,
  user_id uuid not null references public.xora_auth_accounts(id) on delete cascade,
  actor_id text,
  kind text not null,
  post_id text,
  message text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists xora_notifications_user_created_idx
  on public.xora_notifications (user_id, created_at desc);

create table if not exists public.xora_notification_state (
  user_id uuid not null references public.xora_auth_accounts(id) on delete cascade,
  notification_id text not null,
  read boolean not null default false,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, notification_id)
);
create index if not exists xora_notification_state_user_idx
  on public.xora_notification_state (user_id);

alter table public.xora_support_tickets enable row level security;
alter table public.xora_notifications enable row level security;
alter table public.xora_notification_state enable row level security;

revoke all on public.xora_support_tickets from anon, authenticated;
revoke all on public.xora_notifications from anon, authenticated;
revoke all on public.xora_notification_state from anon, authenticated;

grant select, insert, update, delete on public.xora_support_tickets to service_role;
grant select, insert, update, delete on public.xora_notifications to service_role;
grant select, insert, update, delete on public.xora_notification_state to service_role;
