\set ON_ERROR_STOP on
begin;
set local timezone='UTC';

insert into auth.users(id,email) values
 ('11111111-1111-4111-8111-111111111111','manager@example.invalid'),
 ('22222222-2222-4222-8222-222222222222','employee@example.invalid'),
 ('33333333-3333-4333-8333-333333333333','pending@example.invalid');

do $$
begin
  if (select role<>'employee' or active from public.profiles where id='33333333-3333-4333-8333-333333333333') then
    raise exception 'Registration must provision an inactive employee';
  end if;
  if has_table_privilege('authenticated','public.orders','SELECT') or
     has_table_privilege('authenticated','public.audit_logs','UPDATE') or
     has_function_privilege('authenticated','public.intentos_can(uuid,text)','EXECUTE') then
    raise exception 'Application data or privileged RPC exposed to client';
  end if;
end $$;
update public.profiles set active=true where id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
update public.profiles set role='manager' where id='11111111-1111-4111-8111-111111111111';

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $$
begin
  if (select count(*) from public.profiles)<>1 then raise exception 'RLS exposed another profile'; end if;
  begin
    update public.profiles set role='administrator';
    raise exception 'Role escalation permitted';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role service_role;

do $$
declare
  manager constant uuid := '11111111-1111-4111-8111-111111111111';
  employee constant uuid := '22222222-2222-4222-8222-222222222222';
  request_key constant uuid := '11111111-2222-4222-8222-222222222222';
  lease constant uuid := '44444444-4444-4444-8444-444444444444';
  write_key constant uuid := '55555555-5555-4555-8555-555555555555';
  run_id uuid;
  approval_id uuid;
  payload jsonb := '{"id":"DEMO-O01","previousStatus":"pending","status":"processing"}';
  state jsonb := '{"status":"pending","steps":[{"id":"step-1","status":"pending"}]}';
  result jsonb;
begin
  if not public.intentos_can(manager,'update_orders') or public.intentos_can(employee,'update_orders') then raise exception 'Incorrect permissions'; end if;
  begin
    perform public.intentos_mutate(employee,gen_random_uuid(),'order_status',payload);
    raise exception 'Employee wrote an order';
  exception when insufficient_privilege then null;
  end;
  run_id := public.intentos_submit(manager,request_key,'Process DEMO-O01','Update order','{}',state);
  if public.intentos_submit(manager,request_key,'Process DEMO-O01','Update order','{}',state) <> run_id then raise exception 'Duplicate intent executed'; end if;
  begin
    perform public.intentos_submit(manager,request_key,'Another request','Update order','{}',state);
    raise exception 'Idempotency conflict ignored';
  exception when unique_violation then null;
  end;
  update public.workflows set lease_token=lease, lease_until=now()+interval '2 minutes' where id=run_id;
  if public.intentos_save(employee,run_id,lease,state,'Cross-user write') then raise exception 'Cross-user workflow update accepted'; end if;
  state := state || '{"interpretation":{"summary":"Use the specified order","objectives":[{"goal":"update_order","id":"DEMO-O01","status":"processing"}]}}';
  perform public.intentos_save(manager,run_id,lease,state,'Clarification answered',null,true);
  if (select i.interpretation from public.intents i join public.workflows w on w.intent_id=i.id where w.id=run_id)<>'Use the specified order' then
    raise exception 'Clarification was not persisted with the plan';
  end if;
  state := jsonb_set(state,'{status}','"running"');
  if not public.intentos_save(manager,run_id,lease,state,'Start') then raise exception 'Workflow could not start'; end if;
  begin
    perform public.intentos_mutate(manager,write_key,'order_status',payload,run_id,lease,'step-1');
    raise exception 'Order updated without approval';
  exception when insufficient_privilege then null;
  end;
  state := jsonb_set(state,'{status}','"awaiting_approval"');
  perform public.intentos_save(manager,run_id,lease,state,'Await approval','step-1');
  insert into public.approvals(workflow_id,step_id,user_id,action,affected_records,expected_changes,reason,risk)
    values(run_id,'step-1',manager,'Update',array['DEMO-O01'],payload,'Test review','high') returning id into approval_id;
  begin
    perform public.intentos_decide(employee,approval_id,true);
    raise exception 'Employee approved a change';
  exception when insufficient_privilege then null;
  end;
  perform public.intentos_decide(manager,approval_id,false);
  state := jsonb_set(state,'{status}','"running"');
  perform public.intentos_save(manager,run_id,lease,state,'Resume after rejection','step-1');
  begin
    perform public.intentos_mutate(manager,write_key,'order_status',payload,run_id,lease,'step-1');
    raise exception 'Rejected approval executed';
  exception when insufficient_privilege then null;
  end;
  state := jsonb_set(state,'{status}','"awaiting_approval"');
  perform public.intentos_save(manager,run_id,lease,state,'Review updated plan','step-1');
  update public.approvals set status='pending',expires_at=now()-interval '1 second' where id=approval_id;
  begin
    perform public.intentos_decide(manager,approval_id,true);
    raise exception 'Expired approval accepted';
  exception when check_violation then null;
  end;
  update public.approvals set expires_at=now()+interval '5 minutes' where id=approval_id;
  perform public.intentos_decide(manager,approval_id,true);
  state := jsonb_set(state,'{status}','"running"');
  perform public.intentos_save(manager,run_id,lease,state,'Resume approved operation','step-1');
  result := public.intentos_mutate(manager,write_key,'order_status',payload,run_id,lease,'step-1');
  if result->>'status'<>'processing' or (select status from public.orders where id='DEMO-O01')<>'processing' then raise exception 'Order verification failed'; end if;
  if public.intentos_mutate(manager,write_key,'order_status',payload,run_id,lease,'step-1')<>result then raise exception 'Write did not reuse receipt'; end if;
  if (select count(*) from public.audit_logs where action='order_status' and workflow_id=run_id)<>1 then raise exception 'Audit not written once'; end if;
  if not exists(select 1 from public.audit_logs where action='order_status' and workflow_id=run_id
      and before_state->>'status'='pending' and after_state->>'status'='processing' and verification is not null) then raise exception 'Missing before/after verification'; end if;

  -- Simulate a later action failing. The verified prior action and audit remain committed within the workflow.
  begin
    perform public.intentos_mutate(manager,gen_random_uuid(),'restock','{"id":"DEMO-P02","title":"Restock hub"}',run_id,lease,'step-2');
    raise exception 'Stock precondition was ignored';
  exception when check_violation then null;
  end;
  result := public.intentos_mutate(manager,gen_random_uuid(),'restock','{"id":"DEMO-P01","title":"Restock keyboard"}',run_id,lease,'step-2');
  if result->>'inventory_id'<>'DEMO-P01' then raise exception 'Restocking failed'; end if;
  perform public.intentos_mutate(manager,gen_random_uuid(),'restock','{"id":"DEMO-P01","title":"Restock keyboard"}',run_id,lease,'step-2');
  if (select count(*) from public.tasks where inventory_id='DEMO-P01' and status<>'completed')<>1 then raise exception 'Duplicate restocking tasks'; end if;

  result := public.intentos_mutate(manager,gen_random_uuid(),'report',jsonb_build_object(
    'title','Completed payments','format','csv','snapshot',jsonb_build_object(
      'summary','Verified report snapshot',
      'rows',(select jsonb_agg(jsonb_build_object('transaction',id,'amount',amount::text)) from public.transactions where status='completed')
    )),run_id,lease,'step-3');
  if result->>'status'<>'ready' or jsonb_array_length(result->'snapshot'->'rows')<>2 then raise exception 'Persisted sales snapshot is incorrect'; end if;
  if not exists(select 1 from public.reports where id=result->>'id' and user_id=manager) then raise exception 'Report missing after verified write'; end if;

  update public.workflows set cancel_requested=true where id=run_id;
  begin
    perform public.intentos_mutate(manager,gen_random_uuid(),'restock','{"id":"DEMO-P03","title":"Restock stand"}',run_id,lease,'step-3');
    raise exception 'Cancelled workflow wrote another record';
  exception when serialization_failure then null;
  end;
  if (select status from public.orders where id='DEMO-O01')<>'processing' then raise exception 'Cancellation rewound verified action'; end if;
end $$;
reset role;
rollback;
