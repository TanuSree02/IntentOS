insert into auth.users values
 ('11111111-1111-4111-8111-111111111111','legacy-admin@example.invalid',now()),
 ('22222222-2222-4222-8222-222222222222','legacy-inactive@example.invalid',now()),
 ('33333333-3333-4333-8333-333333333333','legacy-opt-in@example.invalid',now());
update public.profiles set role='administrator',active=true where id='11111111-1111-4111-8111-111111111111';
insert into public.reports(id,user_id,title,format,status,snapshot) values
 ('legacy-private-report','33333333-3333-4333-8333-333333333333','Legacy report','csv','ready','{}');
