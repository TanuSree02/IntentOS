begin;

create table public.demo_access_requests (
  user_id uuid primary key references public.profiles,
  requested_at timestamptz not null default now()
);
alter table public.demo_access_requests enable row level security;
revoke all on public.demo_access_requests from public, anon, authenticated, service_role;

-- This can request access. Only an operator can change demo_enrollment.
create function public.intentos_demo_access_request(actor uuid, submit boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare profile public.profiles%rowtype;
begin
  select * into profile from public.profiles where id=actor for update;
  if not found then return 'restricted'; end if;
  if not exists(select 1 from auth.users where id=actor and email_confirmed_at is not null) then
    return 'verify_email';
  end if;
  if profile.active or profile.role<>'employee' or profile.demo_enrollment<>'legacy'
    or exists(select 1 from public.demo_workspaces where owner_id=actor) then
    return 'restricted';
  end if;
  if submit then insert into public.demo_access_requests(user_id) values(actor) on conflict do nothing; end if;
  if exists(select 1 from public.demo_access_requests where user_id=actor) then return 'requested'; end if;
  return 'requestable';
end $$;
revoke all on function public.intentos_demo_access_request(uuid,boolean) from public,anon,authenticated;
grant execute on function public.intentos_demo_access_request(uuid,boolean) to service_role;
notify pgrst, 'reload schema';

commit;
