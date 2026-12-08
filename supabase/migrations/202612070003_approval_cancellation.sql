begin;

create function public.intentos_decide(actor uuid, approval_key uuid, accept boolean)
returns public.approvals language plpgsql set search_path = '' as $$
declare result public.approvals%rowtype; target uuid;
begin
  if not public.intentos_can(actor,'approve_changes') then raise exception 'Approval denied' using errcode='42501'; end if;
  select workflow_id into target from public.approvals where id=approval_key;
  perform 1 from public.workflows where id=target and status='awaiting_approval' and not cancel_requested for update;
  if not found then raise exception 'Workflow no longer awaits approval' using errcode='23514'; end if;
  update public.approvals set status=case when accept then 'approved' else 'rejected' end, decided_at=now(),decided_by=actor
    where id=approval_key and status='pending' and expires_at>now()
    returning * into result;
  if not found then raise exception 'Approval already decided or expired' using errcode='23514'; end if;
  insert into public.execution_events(user_id,workflow_id,step_id,status,message)
    values(result.user_id,result.workflow_id,result.step_id,'awaiting_approval',case when accept then 'Change approved' else 'Change rejected' end);
  insert into public.audit_logs(user_id,workflow_id,action,category,permission,status,after_state)
    values(actor,result.workflow_id,case when accept then 'Approve action' else 'Reject action' end,'approval','allowed','completed',
      jsonb_build_object('approvalId',result.id,'decision',result.status,'affectedRecords',result.affected_records));
  return result;
end $$;
revoke all on function public.intentos_decide(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.intentos_decide(uuid,uuid,boolean) to service_role;
commit;
