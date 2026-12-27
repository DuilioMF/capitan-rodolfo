begin;
alter table public.doinglio_core_installations drop constraint doinglio_core_installations_one_per_admin;
alter table public.doinglio_core_installations add constraint doinglio_core_installations_per_admin_database unique(specialist_key,admin_phone_e164,database_name);
alter table public.doinglio_core_installations add constraint doinglio_core_installations_id_database_key unique(installation_id,database_name);
alter table public.doinglio_core_installations add column worker_verified_at timestamptz;
alter table public.doinglio_station_instances add constraint doinglio_station_instances_route_key unique(instance_id,installation_id,database_name);
alter table public.doinglio_phone_installation_access add column instance_id uuid;
alter table public.doinglio_sql_question_queue add column installation_id uuid, add column instance_id uuid, add column database_name text;
do $$
declare
  old_id uuid; new_id uuid; old_admin text; test_instance uuid; main_instance uuid; affected integer;
begin
  select installation_id,admin_phone_e164 into strict old_id,old_admin from public.doinglio_core_installations
    where specialist_key='capitan-rodolfo' and database_name='Maestros' and right(admin_phone_e164,3)='112';
  select instance_id into strict main_instance from public.doinglio_station_instances where installation_id=old_id and database_name='Maestros' and station_id=1;
  select instance_id into strict test_instance from public.doinglio_station_instances where installation_id=old_id and database_name='SiSRL' and station_id=1;
  if not exists(select 1 from public.doinglio_phone_access where phone_e164=old_admin and specialist_key='capitan-rodolfo' and enabled and access_role='admin') then raise exception 'Missing authorized administrator'; end if;
  insert into public.doinglio_core_installations(installation_id,specialist_key,admin_phone_e164,database_name,station_ids,linked_at,last_seen_at)
    values(gen_random_uuid(),'capitan-rodolfo',old_admin,'SiSRL',array[1],now(),null) returning installation_id into new_id;
  update public.doinglio_station_instances set installation_id=new_id,station_name='Prueba',listening_at=null where instance_id=test_instance;
  update public.doinglio_station_instances set station_name='Si SRL',listening_at=null where instance_id=main_instance;
  update public.doinglio_phone_installation_access set instance_id=main_instance where installation_id=old_id and database_name='Maestros' and specialist_key='capitan-rodolfo' and right(phone_e164,3)='049';
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Expected unique subscriber binding'; end if;
  insert into public.doinglio_phone_installation_access(phone_e164,specialist_key,installation_id,database_name,instance_id,linked_at)
    values(old_admin,'capitan-rodolfo',new_id,'SiSRL',test_instance,now())
    on conflict(phone_e164,specialist_key) do update set installation_id=excluded.installation_id,database_name=excluded.database_name,instance_id=excluded.instance_id,linked_at=excluded.linked_at;
  update public.doinglio_phone_access set display_name='Prueba' where phone_e164=old_admin and specialist_key='capitan-rodolfo';
  update public.doinglio_phone_access set display_name='Si SRL' where specialist_key='capitan-rodolfo' and phone_e164 in(select phone_e164 from public.doinglio_phone_installation_access where instance_id=main_instance);
end $$;
alter table public.doinglio_station_instances add constraint doinglio_station_instances_core_database_fkey foreign key(installation_id,database_name) references public.doinglio_core_installations(installation_id,database_name);
alter table public.doinglio_phone_installation_access add constraint doinglio_phone_installation_access_route_fkey foreign key(instance_id,installation_id,database_name) references public.doinglio_station_instances(instance_id,installation_id,database_name);
alter table public.doinglio_sql_question_queue add constraint doinglio_sql_question_queue_route_fkey foreign key(instance_id,installation_id,database_name) references public.doinglio_station_instances(instance_id,installation_id,database_name) match full;
create index doinglio_sql_queue_installation_claim_idx on public.doinglio_sql_question_queue(installation_id,status,requested_at);
create or replace function public.doinglio_queue_assign_route() returns trigger language plpgsql security invoker set search_path='' as $$
declare route record; requested_station integer;
begin
  if new.specialist_key<>'capitan-rodolfo' then return new; end if;
  select s.instance_id,s.installation_id,s.database_name,s.station_id into route
    from public.doinglio_phone_installation_access a
    join public.doinglio_station_instances s on s.instance_id=a.instance_id and s.installation_id=a.installation_id and s.database_name=a.database_name
    join public.doinglio_phone_access p on p.phone_e164=a.phone_e164 and p.specialist_key=a.specialist_key
    where a.phone_e164=new.phone_e164 and a.specialist_key=new.specialist_key and p.enabled
    and (p.payment_exempt or p.paid_until>now()) and s.station_id=any(p.station_ids);
  if not found then raise exception 'PHONE_ROUTE_NOT_AUTHORIZED'; end if;
  requested_station := (new.result_metadata->>'idEstacion')::integer;
  if requested_station is distinct from route.station_id then raise exception 'STATION_ROUTE_MISMATCH'; end if;
  if coalesce(new.result_metadata->>'database_name',route.database_name)<>route.database_name then raise exception 'DATABASE_ROUTE_MISMATCH'; end if;
  if (new.instance_id is not null and new.instance_id<>route.instance_id) or (new.installation_id is not null and new.installation_id<>route.installation_id) or (new.database_name is not null and new.database_name<>route.database_name) then raise exception 'QUEUE_ROUTE_MISMATCH';end if;
  new.instance_id:=route.instance_id; new.installation_id:=route.installation_id; new.database_name:=route.database_name;
  new.result_metadata:=coalesce(new.result_metadata,'{}'::jsonb)||jsonb_build_object('instance_id',route.instance_id,'installation_id',route.installation_id,'database_name',route.database_name);
  return new;
end $$;
revoke all on function public.doinglio_queue_assign_route() from public,anon,authenticated;
grant execute on function public.doinglio_queue_assign_route() to service_role;
create trigger doinglio_queue_assign_route_before_insert before insert on public.doinglio_sql_question_queue for each row execute function public.doinglio_queue_assign_route();
create or replace function public.doinglio_sql_claim_next(p_installation_id uuid,p_database_name text) returns setof public.doinglio_sql_question_queue language sql security invoker set search_path='' as $$
with picked as (
  select q.id from public.doinglio_sql_question_queue q
  join public.doinglio_station_instances s on s.instance_id=q.instance_id and s.installation_id=q.installation_id and s.database_name=q.database_name
  join public.doinglio_core_installations i on i.installation_id=s.installation_id and i.database_name=s.database_name
  join public.doinglio_phone_installation_access a on a.phone_e164=q.phone_e164 and a.specialist_key=q.specialist_key and a.instance_id=s.instance_id and a.installation_id=s.installation_id and a.database_name=s.database_name
  join public.doinglio_phone_access p on p.phone_e164=q.phone_e164 and p.specialist_key=q.specialist_key
  where q.specialist_key='capitan-rodolfo' and q.installation_id=p_installation_id and q.database_name=p_database_name
  and i.worker_verified_at is not null and s.listening_at > now()-interval '150 seconds'
  and p.enabled and (p.payment_exempt or p.paid_until>now()) and s.station_id=any(p.station_ids)
  and (q.status='pending' or (q.status='claimed' and q.claimed_at<now()-interval '3 minutes'))
  order by q.requested_at for update of q skip locked limit 1
) update public.doinglio_sql_question_queue q set status='claimed',claimed_at=now() from picked where q.id=picked.id returning q.*;
$$;
revoke all on function public.doinglio_sql_claim_next(uuid,text) from public,anon,authenticated;
grant execute on function public.doinglio_sql_claim_next(uuid,text) to service_role;
-- Legacy worker calls are intentionally fail-closed, never claim an unscoped job.
create or replace function public.doinglio_sql_claim_next() returns setof public.doinglio_sql_question_queue language sql security invoker set search_path='' as $$ select * from public.doinglio_sql_question_queue where false; $$;
revoke all on function public.doinglio_sql_claim_next() from public,anon,authenticated;
grant execute on function public.doinglio_sql_claim_next() to service_role;
commit;