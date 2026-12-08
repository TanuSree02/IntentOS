begin;
insert into auth.users values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','unconfirmed@example.invalid',null),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','disabled@example.invalid',now()),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','verified@example.invalid',now());
update public.profiles set demo_enrollment='disabled' where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

do $$
declare
  legacy constant uuid := '22222222-2222-4222-8222-222222222222';
  admin constant uuid := '11111111-1111-4111-8111-111111111111';
  unconfirmed constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  disabled constant uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  verified constant uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
begin
  if public.intentos_demo_access_request(legacy,false)<>'requestable' or
    public.intentos_demo_access_request(legacy,true)<>'requested' or
    public.intentos_demo_access_request(legacy,true)<>'requested' then raise exception 'Legacy request did not persist idempotently'; end if;
  if public.intentos_workspace(legacy) is not null or public.intentos_can(legacy,'read_business') then
    raise exception 'Request granted access';
  end if;
  if public.intentos_demo_access_request(unconfirmed,true)<>'verify_email' or
    public.intentos_demo_access_request(disabled,true)<>'restricted' or public.intentos_demo_access_request(admin,true)<>'restricted' then
    raise exception 'Invalid account was allowed to request access';
  end if;
  if has_function_privilege('authenticated','public.intentos_demo_access_request(uuid,boolean)','EXECUTE')
    or has_table_privilege('service_role','public.demo_access_requests','SELECT') then
    raise exception 'Request data exposed outside the narrow RPC';
  end if;
  if (select count(*) from public.demo_access_requests)<>1 then raise exception 'Unexpected request records'; end if;
  update public.profiles set demo_enrollment='eligible' where id=legacy;
  if public.intentos_provision_demo(legacy) is distinct from legacy or public.intentos_provision_demo(verified) is distinct from verified then
    raise exception 'Operator-approved account or verified new signup did not get a personal demo';
  end if;
  if public.intentos_can(legacy,'approve_changes') or public.intentos_can(verified,'update_orders') then
    raise exception 'Demo enrollment escalated privileges';
  end if;
end $$;
rollback;
