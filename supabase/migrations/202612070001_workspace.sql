begin;

create table public.roles (id text primary key check (id in ('administrator','manager','employee')));
insert into public.roles values ('administrator'), ('manager'), ('employee');
create table public.role_permissions (
  role text references public.roles not null,
  operation text not null,
  primary key (role, operation)
);
insert into public.role_permissions
select id, operation from public.roles cross join unnest(array['read_business','write_tasks','create_reports','use_intents']) operation;
insert into public.role_permissions values
 ('administrator','update_orders'),('manager','update_orders'),
 ('administrator','approve_changes'),('manager','approve_changes'),
 ('administrator','view_audit'),('manager','view_audit'),('administrator','manage_roles');

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null default '',
  role text not null default 'employee' references public.roles,
  active boolean not null default false,
  notifications boolean not null default true,
  require_review boolean not null default true
);
create function public.intentos_new_profile() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id) values (new.id) on conflict do nothing;
  return new;
end $$;
revoke all on function public.intentos_new_profile() from public, anon, authenticated;
create trigger intentos_new_profile after insert on auth.users for each row execute function public.intentos_new_profile();
insert into public.profiles(id) select id from auth.users on conflict do nothing;

create function public.intentos_can(actor uuid, permission text) returns boolean
language sql stable set search_path = '' as $$
  select exists(select 1 from public.profiles p join public.role_permissions r on r.role = p.role
                where p.id = actor and p.active and r.operation = permission)
$$;
revoke all on function public.intentos_can(uuid,text) from public, anon, authenticated;
grant execute on function public.intentos_can(uuid,text) to service_role;

create table public.customers (
  id text primary key default gen_random_uuid()::text,
  name text not null, email text not null unique, status text not null default 'active',
  created_at timestamptz not null default now()
);
create table public.products (
  id text primary key default gen_random_uuid()::text,
  sku text not null unique, name text not null, category text not null,
  unit_price numeric(14,2) not null check (unit_price >= 0)
);
create table public.inventory (
  id text primary key references public.products,
  available integer not null check (available >= 0),
  minimum integer not null check (minimum >= 0),
  updated_at timestamptz not null default now()
);
create table public.orders (
  id text primary key default gen_random_uuid()::text,
  customer_id text not null references public.customers,
  amount numeric(14,2) not null check (amount >= 0),
  payment_status text not null check (payment_status in ('pending','paid','failed','refunded')),
  status text not null check (status in ('pending','processing','shipped','delivered','cancelled')),
  created_at timestamptz not null default now()
);
create table public.order_items (
  order_id text references public.orders not null,
  product_id text references public.products not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  primary key(order_id,product_id)
);
create table public.transactions (
  id text primary key default gen_random_uuid()::text,
  order_id text not null references public.orders,
  amount numeric(14,2) not null check (amount >= 0),
  method text not null,
  status text not null check (status in ('pending','completed','failed','refunded')),
  failure_reason text,
  created_at timestamptz not null default now()
);

create table public.intents (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles,
  objective text not null check (length(objective) between 1 and 4000),
  interpretation text not null, parameters jsonb not null,
  created_at timestamptz not null default now(),
  request_id uuid not null, unique(user_id,request_id)
);
create table public.workflows (
  id uuid primary key default gen_random_uuid(), intent_id uuid not null unique references public.intents,
  user_id uuid not null references public.profiles, status text not null default 'pending'
    check (status in ('pending','running','completed','failed','awaiting_approval','retrying','blocked','cancelled')),
  state jsonb not null default '{}', revision integer not null default 0,
  lease_token uuid, lease_until timestamptz, cancel_requested boolean not null default false, started_at timestamptz, completed_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.workflow_steps (
  id text not null, workflow_id uuid not null references public.workflows,
  status text not null check (status in ('pending','running','completed','failed','awaiting_approval','retrying','blocked','cancelled','skipped')),
  data jsonb not null, primary key(workflow_id,id)
);
create table public.execution_events (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles,
  workflow_id uuid not null references public.workflows, step_id text,
  timestamp timestamptz not null default now(), status text not null, message text not null
);
create table public.approvals (
  id uuid primary key default gen_random_uuid(), workflow_id uuid not null references public.workflows,
  step_id text not null, user_id uuid not null references public.profiles,
  action text not null, affected_records text[] not null, expected_changes jsonb not null,
  reason text not null, risk text not null check (risk in ('low','medium','high')),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  decided_at timestamptz, decided_by uuid references public.profiles,
  unique(workflow_id,step_id)
);
create table public.tasks (
  id text primary key default gen_random_uuid()::text, title text not null, description text not null default '',
  user_id uuid not null references public.profiles, assignee_id uuid references public.profiles,
  priority text not null check (priority in ('low','medium','high')),
  status text not null check (status in ('todo','in_progress','completed')),
  due_at date, source text not null check (source in ('manual','ai')),
  workflow_id uuid references public.workflows, inventory_id text references public.inventory,
  created_at timestamptz not null default now()
);
create unique index one_open_restock_task on public.tasks(inventory_id) where status <> 'completed' and inventory_id is not null;
create table public.reports (
  id text primary key default gen_random_uuid()::text, user_id uuid not null references public.profiles,
  title text not null, format text not null check (format in ('pdf','csv')),
  status text not null check (status in ('ready','pending','failed')), snapshot jsonb not null,
  created_at timestamptz not null default now()
);
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles,
  workflow_id uuid references public.workflows, timestamp timestamptz not null default now(),
  action text not null, category text not null, permission text not null, status text not null,
  before_state jsonb, after_state jsonb, error text, verification text
);
create table public.mutation_receipts (
  user_id uuid not null references public.profiles, request_id uuid not null,
  action text not null, input jsonb not null, result jsonb not null, primary key(user_id,request_id)
);
create table public.interaction_events (
  id uuid primary key, user_id uuid not null references public.profiles,
  mode text not null check(mode in ('manual','intent')), surface text not null, created_at timestamptz not null default now()
);

create index orders_created on public.orders(created_at desc);
create index orders_customer on public.orders(customer_id);
create index transactions_order on public.transactions(order_id);
create index transactions_status_date on public.transactions(status,created_at desc);
create index tasks_owner_date on public.tasks(user_id,created_at desc);
create index tasks_assignee on public.tasks(assignee_id);
create index intents_owner_date on public.intents(user_id,created_at desc);
create index workflows_owner_date on public.workflows(user_id,created_at desc);
create index execution_events_run_date on public.execution_events(workflow_id,timestamp);
create index approvals_owner_status on public.approvals(user_id,status,expires_at);
create index audit_owner_date on public.audit_logs(user_id,timestamp desc);
create index reports_owner_date on public.reports(user_id,created_at desc);
create index interactions_owner_date on public.interaction_events(user_id,created_at);

do $$
declare rel text;
begin
  foreach rel in array array['roles','role_permissions','profiles','customers','products','inventory','orders','order_items',
    'transactions','tasks','intents','workflows','workflow_steps','execution_events','approvals','reports','audit_logs',
    'mutation_receipts','interaction_events'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public, anon, authenticated',rel);
    execute format('grant select, insert, update on public.%I to service_role',rel);
  end loop;
end $$;
revoke update on public.audit_logs, public.execution_events, public.mutation_receipts, public.interaction_events from service_role;

grant select(id,name,role,active,notifications,require_review) on public.profiles to authenticated;
create policy own_profile on public.profiles for select to authenticated using ((select auth.uid()) = id);
commit;
