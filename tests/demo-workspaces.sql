\set ON_ERROR_STOP on
begin;

insert into auth.users values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','new-a@example.invalid',null),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','new-b@example.invalid',now()),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','disabled@example.invalid',now());

do $$
declare
  a constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  b constant uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  disabled constant uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  legacy_admin constant uuid := '11111111-1111-4111-8111-111111111111';
  legacy_inactive constant uuid := '22222222-2222-4222-8222-222222222222';
  legacy_opt_in constant uuid := '33333333-3333-4333-8333-333333333333';
  lease constant uuid := 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  shared constant uuid := '00000000-0000-0000-0000-000000000000';
  plan constant jsonb := '{"status":"pending","steps":[]}';
  run_id uuid;
  private_run uuid;
  approval_id uuid;
  outcome jsonb;
  stock_id text;
  b_stock_id text;
begin
  if public.intentos_provision_demo(a) is not null or public.intentos_can(a,'read_business') then
    raise exception 'Unverified signup got access';
  end if;
  if public.intentos_provision_demo(legacy_inactive) is not null then raise exception 'Legacy inactive account was activated'; end if;
  if public.intentos_provision_demo(legacy_admin) is distinct from shared or not public.intentos_can(legacy_admin,'approve_changes') then
    raise exception 'Legacy administrator access changed';
  end if;
  update auth.users set email_confirmed_at=now() where id=a;
  if public.intentos_provision_demo(a) is distinct from a or public.intentos_provision_demo(a) is distinct from a
    or public.intentos_provision_demo(b) is distinct from b then
    raise exception 'Verified signups were not provisioned idempotently';
  end if;
  private_run := public.intentos_submit(legacy_admin,gen_random_uuid(),'Process shared order','Update order','{}',plan);
  update public.workflows set lease_token=lease,lease_until=now()+interval '5 minutes' where id=private_run;
  perform public.intentos_save(legacy_admin,private_run,lease,'{"status":"running","steps":[]}','Run');
  begin
    perform public.intentos_mutate(legacy_admin,gen_random_uuid(),'order_status','{"id":"DEMO-O01","status":"processing","previousStatus":"pending"}',private_run,lease,'step-1');
    raise exception 'Shared workflow bypassed approval';
  exception when insufficient_privilege then null;
  end;
  perform public.intentos_save(legacy_admin,private_run,lease,'{"status":"awaiting_approval","steps":[]}','Review');
  insert into public.approvals(workflow_id,step_id,user_id,action,affected_records,expected_changes,reason,risk)
    values(private_run,'step-1',legacy_admin,'Update',array['DEMO-O01'],'{"id":"DEMO-O01","status":"processing","previousStatus":"pending"}','Test','high')
    returning id into approval_id;
  perform public.intentos_decide(legacy_admin,approval_id,true);
  perform public.intentos_save(legacy_admin,private_run,lease,'{"status":"running","steps":[]}','Resume');
  perform public.intentos_mutate(legacy_admin,gen_random_uuid(),'order_status','{"id":"DEMO-O01","status":"processing","previousStatus":"pending"}',private_run,lease,'step-1');
  if (select status from public.orders where id='DEMO-O01')<>'processing' then raise exception 'Shared approved workflow did not execute'; end if;
  if (select count(*) from public.orders where workspace_id=a)<>3 or (select count(*) from public.orders where workspace_id=b)<>3
    or (select count(*) from public.orders where workspace_id=shared)<>3 then raise exception 'Seed partition failed'; end if;
  if (select role<>'employee' or active from public.profiles where id=a) or
    not public.intentos_can(a,'use_intents') or not public.intentos_can(a,'write_tasks') or not public.intentos_can(a,'create_reports') or
    public.intentos_can(a,'approve_changes') or public.intentos_can(a,'update_orders') or public.intentos_can(a,'view_audit') then
    raise exception 'Demo permission boundary failed';
  end if;
  update public.profiles set demo_enrollment='eligible' where id=legacy_opt_in;
  if public.intentos_provision_demo(legacy_opt_in) is distinct from legacy_opt_in
    or (select workspace_id from public.reports where id='legacy-private-report') is distinct from shared then
    raise exception 'Explicit legacy enrollment moved private history';
  end if;
  update public.profiles set demo_enrollment='disabled' where id=disabled;
  if public.intentos_provision_demo(disabled) is not null then raise exception 'A disabled account got access'; end if;

  select id into stock_id from public.inventory where workspace_id=a and available<minimum limit 1;
  select id into b_stock_id from public.inventory where workspace_id=b and available<minimum limit 1;
  run_id := public.intentos_submit(a,gen_random_uuid(),'Find low stock and restock','Restock','{}',plan);
  update public.workflows set lease_token=lease,lease_until=now()+interval '5 minutes' where id=run_id;
  if not public.intentos_save(a,run_id,lease,'{"status":"running","steps":[]}','Execute') then raise exception 'Demo execution refused'; end if;
  outcome := public.intentos_mutate(a,gen_random_uuid(),'restock',jsonb_build_object('id',stock_id,'title','Demo restock'),run_id,lease,'step-1');
  if outcome->>'source'<>'ai' or outcome->>'workspace_id'<>a::text then raise exception 'Demo workflow task was not isolated'; end if;
  begin
    perform public.intentos_mutate(b,gen_random_uuid(),'restock',jsonb_build_object('id',stock_id,'title','Cross-workspace task'));
    raise exception 'Cross-workspace stock write succeeded';
  exception when no_data_found then null;
  end;
  begin
    perform public.intentos_mutate(a,gen_random_uuid(),'restock','{"id":"DEMO-P01","title":"Private stock write"}');
    raise exception 'Demo could write legacy stock';
  exception when no_data_found then null;
  end;
  begin
    perform public.intentos_mutate(b,gen_random_uuid(),'task_status',jsonb_build_object('id',outcome->>'id','status','completed'));
    raise exception 'Cross-workspace task change succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.intentos_mutate(a,gen_random_uuid(),'new_task',jsonb_build_object('title','Cross-workspace assignment','assigneeId',b));
    raise exception 'Cross-workspace assignment succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.intentos_mutate(a,gen_random_uuid(),'order_status','{"id":"DEMO-O01","status":"processing","previousStatus":"pending"}');
    raise exception 'Demo employee updated order status';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.intentos_decide(a,gen_random_uuid(),true);
    raise exception 'Demo employee approved changes';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.order_items(order_id,product_id,quantity,unit_price,workspace_id) values('DEMO-O01',b_stock_id,1,1,shared);
    raise exception 'Cross-workspace nested relationship allowed';
  exception when foreign_key_violation then null;
  end;
  if not exists(select 1 from public.audit_logs where workflow_id=run_id and workspace_id=a and verification is not null) then
    raise exception 'Demo audit not retained in scope';
  end if;
  if public.intentos_save(b,run_id,lease,'{"status":"completed","steps":[]}','Invalid scope') then raise exception 'Workflow scope bypass'; end if;
end $$;

set local role service_role;
select public.intentos_mutate('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',gen_random_uuid(),'new_task','{"title":"Service RPC write"}')->>'source' = 'manual' as service_mutation_ok \gset
\if :service_mutation_ok
\else
  \quit 1
\endif
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
do $$
begin
  if (select count(*) from public.orders)<>3 or exists(select 1 from public.orders where workspace_id<>auth.uid())
    or exists(select 1 from public.inventory where workspace_id<>auth.uid())
    or exists(select 1 from public.transactions where workspace_id<>auth.uid()) then raise exception 'RLS leaked business records'; end if;
  if exists(select 1 from public.audit_logs) or
    has_table_privilege('service_role','public.orders','SELECT') or has_table_privilege('service_role','public.tasks','SELECT') or
    has_function_privilege('authenticated','public.intentos_provision_demo(uuid)','EXECUTE') then raise exception 'Browser gained elevated privileges'; end if;
end $$;
select set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true);
do $$
begin
  if (select count(*) from public.tasks)<>1 or exists(select 1 from public.tasks where workspace_id<>auth.uid()) then raise exception 'RLS leaked another demo account task'; end if;
end $$;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$
begin
  if not exists(select 1 from public.audit_logs) or
    exists(select 1 from public.audit_logs where workspace_id<>'00000000-0000-0000-0000-000000000000') then
    raise exception 'Shared audit policy did not preserve shared history isolation';
  end if;
end $$;
reset role;

update public.profiles set demo_enrollment='disabled' where id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$
begin
  if public.intentos_provision_demo('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') is not null then
    raise exception 'Revoked demo access was automatically restored';
  end if;
end $$;
rollback;
