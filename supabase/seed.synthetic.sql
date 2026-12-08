-- Optional synthetic business records. Run only on a demo workspace.
begin;
insert into public.customers(id,name,email) values
 ('DEMO-C01','Avery Shah','avery@example.invalid'),('DEMO-C02','Sam Ortiz','sam@example.invalid'),('DEMO-C03','Morgan Lee','morgan@example.invalid')
 on conflict(id) do nothing;
insert into public.products(id,sku,name,category,unit_price) values
 ('DEMO-P01','DEMO-KB-01','Compact keyboard','Peripherals',85),
 ('DEMO-P02','DEMO-HB-02','Travel USB-C hub','Accessories',44),
 ('DEMO-P03','DEMO-ST-03','Aluminum laptop stand','Accessories',59)
 on conflict(id) do nothing;
insert into public.inventory(id,available,minimum) values ('DEMO-P01',4,12),('DEMO-P02',32,10),('DEMO-P03',2,8)
 on conflict(id) do nothing;
insert into public.orders(id,customer_id,amount,payment_status,status,created_at) values
 ('DEMO-O01','DEMO-C01',85,'failed','pending',now()),
 ('DEMO-O02','DEMO-C02',44,'paid','processing',now()-interval '1 day'),
 ('DEMO-O03','DEMO-C03',118,'paid','delivered',date_trunc('month',now())-interval '4 days')
 on conflict(id) do nothing;
insert into public.order_items values ('DEMO-O01','DEMO-P01',1,85),('DEMO-O02','DEMO-P02',1,44),('DEMO-O03','DEMO-P03',2,59)
 on conflict do nothing;
insert into public.transactions(id,order_id,amount,method,status,failure_reason,created_at) values
 ('DEMO-T01','DEMO-O01',85,'card','failed','Issuer declined the payment',now()),
 ('DEMO-T02','DEMO-O02',44,'wallet','completed',null,now()-interval '1 day'),
 ('DEMO-T03','DEMO-O03',118,'card','completed',null,date_trunc('month',now())-interval '4 days')
 on conflict(id) do nothing;
commit;
