begin;

create function public.intentos_submit(actor uuid, request_key uuid, objective_text text, interpreted text, params jsonb, plan jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare intent_key uuid; run_key uuid; previous text; step jsonb;
begin
  if not public.intentos_can(actor,'use_intents') then raise exception 'Intent access denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text,0));
  select id, objective into intent_key, previous from public.intents where user_id=actor and request_id=request_key;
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

create function public.intentos_save(actor uuid, run_key uuid, lease uuid, plan jsonb, event_message text, step_key text default null, update_intent boolean default false)
returns boolean language plpgsql set search_path = '' as $$
declare step jsonb; next_status text := plan->>'status';
begin
  update public.workflows set
    state=plan, status=next_status, revision=revision+1,
    started_at=case when next_status='running' then coalesce(started_at,now()) else started_at end,
    completed_at=case when next_status in ('completed','failed','blocked','cancelled') then now() else null end
  where id=run_key and user_id=actor and lease_token=lease and lease_until>now();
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

create function public.intentos_mutate(actor uuid, request_key uuid, operation text, payload jsonb, run_key uuid default null,
  lease uuid default null, step_key text default null, needs_approval boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare
  prior public.mutation_receipts%rowtype;
  required text;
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
  if run_key is not null then
    perform 1 from public.workflows where id=run_key and user_id=actor and lease_token=lease and lease_until>now() and status='running' and not cancel_requested for update;
    if not found then raise exception 'Workflow lease expired' using errcode='40001'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text,0));
  select * into prior from public.mutation_receipts where user_id=actor and request_id=request_key;
  if found then
    if prior.action<>operation or prior.input<>payload then raise exception 'Idempotency key already used' using errcode='23505'; end if;
    return prior.result;
  end if;
  if run_key is not null and (operation='order_status' or needs_approval) then
    select * into approved from public.approvals where workflow_id=run_key and step_id=step_key
      and user_id=actor and status='approved' and expires_at>now() for update;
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
    select to_jsonb(o) into before_value from public.orders o where id=row_key for update;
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
    update public.orders set status=payload->>'status' where id=row_key;
    select to_jsonb(o) into after_value from public.orders o where id=row_key;
    if (after_value->>'status') is distinct from (payload->>'status') then raise exception 'Order verification failed'; end if;
  elsif operation in ('new_task','restock') then
    if operation='restock' then
      select * into stock from public.inventory where id=payload->>'id' for update;
      if not found then raise exception 'Inventory item not found' using errcode='P0002'; end if;
      if stock.available>=stock.minimum then raise exception 'Item is no longer below its minimum' using errcode='23514'; end if;
      before_value := to_jsonb(stock);
      select id into row_key from public.tasks where inventory_id=stock.id and status<>'completed';
    end if;
    if row_key is null then
      insert into public.tasks(title,description,user_id,assignee_id,priority,status,due_at,source,workflow_id,inventory_id)
        values(payload->>'title',coalesce(payload->>'description',''),actor,(payload->>'assigneeId')::uuid,
        coalesce(payload->>'priority','medium'),coalesce(payload->>'status','todo'),(payload->>'dueAt')::date,
        case when run_key is null then 'manual' else 'ai' end,run_key,stock.id) returning id into row_key;
    end if;
    select to_jsonb(t) into after_value from public.tasks t where id=row_key;
    if operation='restock' and (after_value->>'inventory_id') is distinct from stock.id then raise exception 'Restock verification failed'; end if;
    if operation='new_task' and (after_value->>'title') is distinct from (payload->>'title') then raise exception 'Task verification failed'; end if;
  elsif operation='task_status' then
    row_key := payload->>'id';
    select to_jsonb(t) into before_value from public.tasks t where id=row_key and
      (user_id=actor or assignee_id=actor or public.intentos_can(actor,'approve_changes')) for update;
    if not found then raise exception 'Task not found or access denied' using errcode='42501'; end if;
    update public.tasks set status=payload->>'status' where id=row_key;
    select to_jsonb(t) into after_value from public.tasks t where id=row_key;
    if (after_value->>'status') is distinct from (payload->>'status') then raise exception 'Task verification failed'; end if;
  elsif operation='report' then
    insert into public.reports(user_id,title,format,status,snapshot)
      values(actor,payload->>'title',payload->>'format','ready',payload->'snapshot') returning id into row_key;
    select to_jsonb(r) into after_value from public.reports r where id=row_key;
    if (after_value->'snapshot') is distinct from (payload->'snapshot') then raise exception 'Report verification failed'; end if;
  end if;
  if after_value is null then raise exception 'Verification returned no record'; end if;
  insert into public.mutation_receipts values(actor,request_key,operation,payload,after_value);
  insert into public.audit_logs(user_id,workflow_id,action,category,permission,status,before_state,after_state,verification)
    values(actor,run_key,operation,'mutation','allowed','completed',before_value,
      case when operation='report' then after_value-'snapshot' else after_value end,'Database state re-read and verified in transaction');
  return after_value;
end $$;

revoke all on function public.intentos_submit(uuid,uuid,text,text,jsonb,jsonb),
 public.intentos_save(uuid,uuid,uuid,jsonb,text,text,boolean),
 public.intentos_mutate(uuid,uuid,text,jsonb,uuid,uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.intentos_submit(uuid,uuid,text,text,jsonb,jsonb),
 public.intentos_save(uuid,uuid,uuid,jsonb,text,text,boolean),
 public.intentos_mutate(uuid,uuid,text,jsonb,uuid,uuid,text,boolean) to service_role;
commit;
