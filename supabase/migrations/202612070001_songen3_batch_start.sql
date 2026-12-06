begin;

-- Scoped, server-only transport: no new count table and no alternate score writer.
create or replace function public.submit_songen3_online_starts_batch_v1(p_events jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '100ms'
as $$
declare
  item record;
  statuses jsonb := '{}'::jsonb;
  received_count integer;
  gate integer;
begin
  -- Reuse the exact credential check for the existing narrow writer.
  perform public.submit_songen3_online_event(null);
  if pg_catalog.jsonb_typeof(p_events) is distinct from 'array' then
    raise exception 'Invalid start batch' using errcode = 'PT400';
  end if;
  received_count := pg_catalog.jsonb_array_length(p_events);
  if received_count not between 1 and 12 or pg_catalog.octet_length(p_events::text) > 12288 then
    raise exception 'Invalid start batch size' using errcode = 'PT400';
  end if;

  -- Fixed admission lanes, no table counter or long lock queue.
  gate := ((pg_catalog.hashtext(p_events->0->>'matchId')::bigint + 2147483648) % 8)::integer;
  if not pg_catalog.pg_try_advisory_xact_lock(199067203, coalesce(gate, 0)) then
    raise exception 'Start batch busy' using errcode = 'PT429';
  end if;

  -- Sort identical keys consistently for concurrent mixed legacy/batch writers.
  for item in
    select e.body, e.n
    from pg_catalog.jsonb_array_elements(p_events) with ordinality as e(body,n)
    order by (e.body->>'matchId') collate "C", (e.body->>'seat') collate "C", e.n
  loop
    begin
      if item.body->>'kind' is distinct from 'start' then
        raise exception 'Start batch accepts no result' using errcode = 'PT400';
      end if;
      if public.record_songen3_online_event(item.body) is true then
        statuses := statuses || pg_catalog.jsonb_build_object(item.n::text, 'accepted');
      else
        statuses := statuses || pg_catalog.jsonb_build_object(item.n::text, 'retry');
      end if;
    exception
      when sqlstate 'PT400' or sqlstate 'PT409' then
        statuses := statuses || pg_catalog.jsonb_build_object(item.n::text, 'rejected');
      when lock_not_available or serialization_failure or deadlock_detected then
        statuses := statuses || pg_catalog.jsonb_build_object(item.n::text, 'retry');
    end;
  end loop;

  return pg_catalog.jsonb_build_object('items', statuses);
end;
$$;

revoke all on function public.submit_songen3_online_starts_batch_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_songen3_online_starts_batch_v1(jsonb) to anon;
notify pgrst, 'reload schema';
commit;
