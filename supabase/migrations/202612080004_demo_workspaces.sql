begin;

-- Existing accounts remain legacy accounts, including inactive accounts.
alter table public.profiles add column demo_enrollment text not null default 'legacy'
  check (demo_enrollment in ('legacy','eligible','disabled'));

create or replace function public.intentos_new_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id,demo_enrollment) values(new.id,'eligible') on conflict do nothing;
  return new;
end $$;

create table public.demo_workspaces (
  owner_id uuid primary key references public.profiles,
  created_at timestamptz not null default now()
);
alter table public.demo_workspaces enable row level security;
revoke all on public.demo_workspaces from public, anon, authenticated, service_role;

-- A fixed ID preserves the scope of all existing shared business records and history.
do $$
declare relation text;
begin
  foreach relation in array array['customers','products','inventory','orders','order_items','transactions','tasks',
    'intents','workflows','execution_events','approvals','reports','audit_logs','mutation_receipts','interaction_events'] loop
    execute format('alter table public.%I add column workspace_id uuid not null default %L',relation,'00000000-0000-0000-0000-000000000000');
    execute format('create index on public.%I(workspace_id)',relation);
  end loop;
end $$;

-- PostgREST uses these relationships for nested reads. Scope participates in every join.
alter table public.customers add unique (id,workspace_id);
alter table public.products add unique (id,workspace_id);
alter table public.orders add unique (id,workspace_id);
alter table public.inventory add unique (id,workspace_id);

alter table public.inventory drop constraint inventory_id_fkey,
  add foreign key (id,workspace_id) references public.products(id,workspace_id);
alter table public.orders drop constraint orders_customer_id_fkey,
  add foreign key (customer_id,workspace_id) references public.customers(id,workspace_id);
alter table public.order_items drop constraint order_items_order_id_fkey, drop constraint order_items_product_id_fkey,
  add foreign key (order_id,workspace_id) references public.orders(id,workspace_id),
  add foreign key (product_id,workspace_id) references public.products(id,workspace_id);
alter table public.transactions drop constraint transactions_order_id_fkey,
  add foreign key (order_id,workspace_id) references public.orders(id,workspace_id);
alter table public.tasks drop constraint tasks_inventory_id_fkey,
  add foreign key (inventory_id,workspace_id) references public.inventory(id,workspace_id);

create function public.intentos_workspace(actor uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select case
    when p.demo_enrollment='legacy' and p.active then '00000000-0000-0000-0000-000000000000'::uuid
    when p.demo_enrollment='eligible' and p.role='employee' and not p.active
      and u.email_confirmed_at is not null then d.owner_id
  end
  from public.profiles p join auth.users u on u.id=p.id
  left join public.demo_workspaces d on d.owner_id=p.id where p.id=actor
$$;
revoke all on function public.intentos_workspace(uuid) from public,anon,authenticated;
grant execute on function public.intentos_workspace(uuid) to service_role;

create or replace function public.intentos_can(actor uuid, permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles p join public.role_permissions r on r.role=p.role
    where p.id=actor and r.operation=permission and public.intentos_workspace(actor) is not null
      and (p.demo_enrollment='legacy' or permission in ('read_business','write_tasks','create_reports','use_intents')))
$$;

create function public.intentos_provision_demo(actor uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  profile public.profiles%rowtype;
  existing uuid;
  tag text := 'DEMO-' || actor::text || '-';
  today timestamptz := now();
  previous_month timestamptz := date_trunc('month',now(),'UTC') - interval '5 days';
begin
  select public.intentos_workspace(actor) into existing;
  if existing is not null then return existing; end if;
  select * into profile from public.profiles where id=actor for update;
  if not found or profile.active or profile.role<>'employee' or profile.demo_enrollment<>'eligible' then return null; end if;
  if not exists(select 1 from auth.users where id=actor and email_confirmed_at is not null) then return null; end if;
  insert into public.demo_workspaces(owner_id) values(actor) on conflict do nothing;
  if not found then return public.intentos_workspace(actor); end if;

  insert into public.customers(id,workspace_id,name,email) values
    (tag||'C01',actor,'Demo customer Avery','avery+'||actor::text||'@example.invalid'),
    (tag||'C02',actor,'Demo customer Morgan','morgan+'||actor::text||'@example.invalid');
  insert into public.products(id,workspace_id,sku,name,category,unit_price) values
    (tag||'P01',actor,tag||'KB','Demo keyboard','Peripherals',85),
    (tag||'P02',actor,tag||'HB','Demo USB-C hub','Accessories',44),
    (tag||'P03',actor,tag||'ST','Demo laptop stand','Accessories',59);
  insert into public.inventory(id,workspace_id,available,minimum) values
    (tag||'P01',actor,4,12),(tag||'P02',actor,32,10),(tag||'P03',actor,2,8);
  insert into public.orders(id,workspace_id,customer_id,amount,payment_status,status,created_at) values
    (tag||'O01',actor,tag||'C01',85,'failed','pending',today),
    (tag||'O02',actor,tag||'C02',44,'paid','processing',today),
    (tag||'O03',actor,tag||'C02',118,'paid','delivered',previous_month);
  insert into public.order_items(order_id,product_id,quantity,unit_price,workspace_id) values
    (tag||'O01',tag||'P01',1,85,actor),(tag||'O02',tag||'P02',1,44,actor),(tag||'O03',tag||'P03',2,59,actor);
  insert into public.transactions(id,workspace_id,order_id,amount,method,status,failure_reason,created_at) values
    (tag||'T01',actor,tag||'O01',85,'card','failed','Demo issuer declined the payment',today),
    (tag||'T02',actor,tag||'O02',44,'wallet','completed',null,today),
    (tag||'T03',actor,tag||'O03',118,'card','completed',null,previous_month);
  return actor;
end $$;
revoke all on function public.intentos_provision_demo(uuid) from public,anon,authenticated;
grant execute on function public.intentos_provision_demo(uuid) to service_role;

create function public.intentos_read_workspace() returns uuid
language sql stable security definer set search_path = '' as $$
  select case when public.intentos_can(auth.uid(),'read_business') then public.intentos_workspace(auth.uid()) end
$$;
revoke all on function public.intentos_read_workspace() from public,anon,authenticated;
grant execute on function public.intentos_read_workspace() to authenticated;

do $$
declare relation text;
begin
  foreach relation in array array['customers','products','inventory','orders','order_items','transactions'] loop
    execute format('grant select on public.%I to authenticated',relation);
    execute format('create policy scoped_business_read on public.%I for select to authenticated using (workspace_id = (select public.intentos_read_workspace()))',relation);
  end loop;
end $$;

create function public.intentos_session_can(permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.intentos_can(auth.uid(),permission)
$$;
revoke all on function public.intentos_session_can(text) from public,anon,authenticated;
grant execute on function public.intentos_session_can(text) to authenticated;

grant select on public.tasks,public.audit_logs to authenticated;
create policy scoped_tasks_read on public.tasks for select to authenticated using (
  workspace_id=(select public.intentos_read_workspace()) and
  (user_id=(select auth.uid()) or assignee_id=(select auth.uid()) or (select public.intentos_session_can('approve_changes')))
);
create policy scoped_audit_read on public.audit_logs for select to authenticated using (
  workspace_id=(select public.intentos_read_workspace()) and (select public.intentos_session_can('view_audit'))
);

-- Old server builds queried these tables with service-role privileges. Refuse those
-- unscoped reads after the migration; supported reads use the caller's JWT and RLS.
revoke select on public.customers,public.products,public.inventory,public.orders,public.order_items,
  public.transactions,public.tasks,public.audit_logs from service_role;

-- Attribute new server-created records without changing or rewriting existing audit/history rows.
create function public.intentos_attribute_workspace() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.workspace_id := coalesce(public.intentos_workspace(new.user_id),'00000000-0000-0000-0000-000000000000'::uuid);
  return new;
end $$;
revoke all on function public.intentos_attribute_workspace() from public,anon,authenticated;
do $$
declare relation text;
begin
  foreach relation in array array['tasks','intents','workflows','execution_events','approvals','reports','audit_logs','mutation_receipts','interaction_events'] loop
    execute format('create trigger attribute_workspace before insert on public.%I for each row execute function public.intentos_attribute_workspace()',relation);
  end loop;
end $$;

create or replace function public.intentos_submit(actor uuid, request_key uuid, objective_text text, interpreted text, params jsonb, plan jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare intent_key uuid; run_key uuid; previous text; step jsonb;
begin
  if not public.intentos_can(actor,'use_intents') then raise exception 'Intent access denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text,0));
  select id, objective into intent_key, previous from public.intents where user_id=actor and request_id=request_key and workspace_id=public.intentos_workspace(actor);
  if found then
    if previous<>objective_text then raise exception 'Idempotency key already used' using errcode='23505'; end if;
    return (select id from public.workflows where intent_id=intent_key);
  end if;
  insert into public.intents(user_id,request_id,objective,interpretation,parameters)
    values(actor,request_key,objective_text,interpreted,params) returning id into intent_key;
  insert into public.workflows(intent_id,user_id,state,status)
    values(intent_key,actor,plan,coalesce(plan->>'status','pending')) returning id into run_key;
  for step in select value from jsonb_array_elements(plan->'steps') loop
    insert into public.workflow_steps values(step->>'id',run_key,step->>'status',step);
  end loop;
  insert into public.execution_events(user_id,workflow_id,status,message)
    values(actor,run_key,coalesce(plan->>'status','pending'),'Intent interpreted and workflow saved');
  insert into public.audit_logs(user_id,workflow_id,action,category,permission,status,after_state)
    values(actor,run_key,'Submit intent','workflow','allowed',coalesce(plan->>'status','pending'),jsonb_build_object('objective',objective_text,'steps',plan->'steps'));
  return run_key;
end $$;

create or replace function public.intentos_save(actor uuid, run_key uuid, lease uuid, plan jsonb, event_message text, step_key text default null, update_intent boolean default false)
returns boolean language plpgsql set search_path = '' as $$
declare step jsonb; next_status text := plan->>'status';
begin
  update public.workflows set
    state=plan, status=next_status, revision=revision+1,
    started_at=case when next_status='running' then coalesce(started_at,now()) else started_at end,
    completed_at=case when next_status in ('completed','failed','blocked','cancelled') then now() else null end
  where id=run_key and user_id=actor and lease_token=lease and lease_until>now()
    and workspace_id=public.intentos_workspace(actor);
  if not found then return false; end if;
  if update_intent then
    update public.intents i set interpretation=plan->'interpretation'->>'summary', parameters=plan->'interpretation'
      from public.workflows w where w.id=run_key and i.id=w.intent_id and i.user_id=actor;
  end if;
  for step in select value from jsonb_array_elements(plan->'steps') loop
    insert into public.workflow_steps values(step->>'id',run_key,step->>'status',step)
      on conflict(workflow_id,id) do update set status=excluded.status,data=excluded.data;
  end loop;
  if event_message is not null then
    insert into public.execution_events(user_id,workflow_id,step_id,status,message)
      values(actor,run_key,step_key,next_status,event_message);
    insert into public.audit_logs(user_id,workflow_id,action,category,permission,status,after_state,error)
      values(actor,run_key,event_message,'workflow',case when next_status='blocked' then 'denied' else 'allowed' end,next_status,
        jsonb_build_object('stepId',step_key),case when next_status='failed' then event_message end);
  end if;
  return true;
end $$;

create or replace function public.intentos_mutate(actor uuid, request_key uuid, operation text, payload jsonb, run_key uuid default null,
  lease uuid default null, step_key text default null, needs_approval boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  prior public.mutation_receipts%rowtype;
  required text;
  scope_id uuid := public.intentos_workspace(actor);
  before_value jsonb;
  after_value jsonb;
  row_key text;
  stock public.inventory%rowtype;
  approved public.approvals%rowtype;
begin
  required := case operation when 'order_status' then 'update_orders'
    when 'new_task' then 'write_tasks' when 'task_status' then 'write_tasks'
    when 'restock' then 'write_tasks' when 'report' then 'create_reports' end;
  if required is null or not public.intentos_can(actor,required) then raise exception 'Action denied' using errcode='42501'; end if;
  if operation='new_task' and payload->>'assigneeId' is not null and (
    public.intentos_workspace((payload->>'assigneeId')::uuid) is distinct from scope_id
    or ((payload->>'assigneeId')::uuid<>actor and not public.intentos_can(actor,'approve_changes'))
  ) then raise exception 'Assignee is outside this workspace or assignment is restricted' using errcode='42501'; end if;
  if run_key is not null then
    perform 1 from public.workflows where id=run_key and user_id=actor and lease_token=lease and lease_until>now() and status='running' and not cancel_requested and workspace_id=scope_id for update;
    if not found then raise exception 'Workflow lease expired' using errcode='40001'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text,0));
  select * into prior from public.mutation_receipts where user_id=actor and request_id=request_key and workspace_id=scope_id;
  if found then
    if prior.action<>operation or prior.input<>payload then raise exception 'Idempotency key already used' using errcode='23505'; end if;
    return prior.result;
  end if;
  if run_key is not null and (operation='order_status' or needs_approval or (
    operation='restock' and scope_id='00000000-0000-0000-0000-000000000000'
    and exists(select 1 from public.profiles p where p.id=actor and p.require_review)
  )) then
    select * into approved from public.approvals where workflow_id=run_key and step_id=step_key
      and user_id=actor and workspace_id=scope_id and status='approved' and expires_at>now() for update;
    if not found or not public.intentos_can(approved.decided_by,'approve_changes') then
      raise exception 'Approval is missing, expired or invalid' using errcode='42501';
    end if;
    if not (payload->>'id'=any(approved.affected_records)) then raise exception 'Record was not approved' using errcode='42501'; end if;
    if operation='order_status' and ((approved.expected_changes->>'status') is distinct from (payload->>'status')
      or (approved.expected_changes->>'previousStatus') is distinct from (payload->>'previousStatus')) then
      raise exception 'Order change was not approved' using errcode='42501';
    end if;
  end if;

  if operation='order_status' then
    row_key := payload->>'id';
    select to_jsonb(o) into before_value from public.orders o where id=row_key and workspace_id=scope_id for update;
    if not found then raise exception 'Order not found' using errcode='P0002'; end if;
    if (before_value->>'status') is distinct from (payload->>'previousStatus') then
      raise exception 'Order changed since review' using errcode='23514';
    end if;
    if not ((before_value->>'status')=payload->>'status' or
      (before_value->>'status'='pending' and payload->>'status' in ('processing','cancelled')) or
      (before_value->>'status'='processing' and payload->>'status' in ('shipped','cancelled')) or
      (before_value->>'status'='shipped' and payload->>'status'='delivered')) then
      raise exception 'Invalid order status transition' using errcode='23514';
    end if;
    update public.orders set status=payload->>'status' where id=row_key and workspace_id=scope_id;
    select to_jsonb(o) into after_value from public.orders o where id=row_key and workspace_id=scope_id;
    if (after_value->>'status') is distinct from (payload->>'status') then raise exception 'Order verification failed'; end if;
  elsif operation in ('new_task','restock') then
    if operation='restock' then
      select * into stock from public.inventory where id=payload->>'id' and workspace_id=scope_id for update;
      if not found then raise exception 'Inventory item not found' using errcode='P0002'; end if;
      if stock.available>=stock.minimum then raise exception 'Item is no longer below its minimum' using errcode='23514'; end if;
      before_value := to_jsonb(stock);
      select id into row_key from public.tasks where inventory_id=stock.id and workspace_id=scope_id and status<>'completed';
    end if;
    if row_key is null then
      insert into public.tasks(title,description,user_id,assignee_id,priority,status,due_at,source,workflow_id,inventory_id)
        values(payload->>'title',coalesce(payload->>'description',''),actor,(payload->>'assigneeId')::uuid,
        coalesce(payload->>'priority','medium'),coalesce(payload->>'status','todo'),(payload->>'dueAt')::date,
        case when run_key is null then 'manual' else 'ai' end,run_key,stock.id) returning id into row_key;
    end if;
    select to_jsonb(t) into after_value from public.tasks t where id=row_key and workspace_id=scope_id;
    if operation='restock' and (after_value->>'inventory_id') is distinct from stock.id then raise exception 'Restock verification failed'; end if;
    if operation='new_task' and (after_value->>'title') is distinct from (payload->>'title') then raise exception 'Task verification failed'; end if;
  elsif operation='task_status' then
    row_key := payload->>'id';
    select to_jsonb(t) into before_value from public.tasks t where id=row_key and workspace_id=scope_id and
      (user_id=actor or assignee_id=actor or public.intentos_can(actor,'approve_changes')) for update;
    if not found then raise exception 'Task not found or access denied' using errcode='42501'; end if;
    update public.tasks set status=payload->>'status' where id=row_key and workspace_id=scope_id;
    select to_jsonb(t) into after_value from public.tasks t where id=row_key and workspace_id=scope_id;
    if (after_value->>'status') is distinct from (payload->>'status') then raise exception 'Task verification failed'; end if;
  elsif operation='report' then
    insert into public.reports(user_id,title,format,status,snapshot)
      values(actor,payload->>'title',payload->>'format','ready',payload->'snapshot') returning id into row_key;
    select to_jsonb(r) into after_value from public.reports r where id=row_key and workspace_id=scope_id;
    if (after_value->'snapshot') is distinct from (payload->'snapshot') then raise exception 'Report verification failed'; end if;
  end if;
  if after_value is null then raise exception 'Verification returned no record'; end if;
  insert into public.mutation_receipts(user_id,request_id,action,input,result) values(actor,request_key,operation,payload,after_value);
  insert into public.audit_logs(user_id,workflow_id,action,category,permission,status,before_state,after_state,verification)
    values(actor,run_key,operation,'mutation','allowed','completed',before_value,
      case when operation='report' then after_value-'snapshot' else after_value end,'Database state re-read and verified in transaction');
  return after_value;
end $$;

create or replace function public.intentos_decide(actor uuid, approval_key uuid, accept boolean)
returns public.approvals language plpgsql set search_path = '' as $$
declare result public.approvals%rowtype; target uuid;
begin
  if not public.intentos_can(actor,'approve_changes') then raise exception 'Approval denied' using errcode='42501'; end if;
  select workflow_id into target from public.approvals where id=approval_key;
  perform 1 from public.workflows where id=target and workspace_id=public.intentos_workspace(actor) and status='awaiting_approval' and not cancel_requested for update;
  if not found then raise exception 'Workflow no longer awaits approval' using errcode='23514'; end if;
  update public.approvals set status=case when accept then 'approved' else 'rejected' end, decided_at=now(),decided_by=actor
    where id=approval_key and workspace_id=public.intentos_workspace(actor) and status='pending' and expires_at>now()
    returning * into result;
  if not found then raise exception 'Approval already decided or expired' using errcode='23514'; end if;
  insert into public.execution_events(user_id,workflow_id,step_id,status,message)
    values(result.user_id,result.workflow_id,result.step_id,'awaiting_approval',case when accept then 'Change approved' else 'Change rejected' end);
  insert into public.audit_logs(user_id,workflow_id,action,category,permission,status,after_state)
    values(actor,result.workflow_id,case when accept then 'Approve action' else 'Reject action' end,'approval','allowed','completed',
      jsonb_build_object('approvalId',result.id,'decision',result.status,'affectedRecords',result.affected_records));
  return result;
end $$;

notify pgrst, 'reload schema';
commit;
