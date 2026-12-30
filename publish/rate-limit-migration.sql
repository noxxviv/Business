-- Rate limiting for the freelancer-os order endpoint (action=order only).
--
-- DEPLOYMENT ORDER (do NOT apply until the paired Edge Function update is
-- approved for release):
--   1. Live spoof test (see TASKS.md): temporary echo function confirming
--      a client-forged cf-connecting-ip is overwritten by the edge on the
--      public Supabase URL. Delete the echo function afterwards.
--   2. Create Supabase secret FOS_RATE_HMAC_KEY (random, >= 32 bytes,
--      e.g. openssl rand -hex 32). The owner creates it himself.
--   3. Apply this SQL, then verify the hourly cleanup job exists and
--      has run successfully (queries in TASKS.md). The public privacy
--      wording is conditional on that scheduled cleanup running
--      normally; keep it conditional unless real monitoring/alerting
--      with a tested response procedure is implemented and verified.
--   4. Verify permissions: fos_rate_log has RLS on with no policies; both
--      functions are executable by service_role only.
--   5. Deploy the updated publish/edge-function.ts.
--   6. Live verification: 5 rapid orders from one IP succeed, the 6th
--      returns HTTP 429 and creates no fos_orders row; parallel orders
--      yield exactly 5 created; missing header/secret yields 503 with no
--      row. Delete all test rows afterwards. Rollback = redeploy the
--      previous function version if any check fails.
--
-- Design (single atomic transaction):
--   * fos_create_order_consume_rate() performs, in ONE transaction:
--     per-fingerprint advisory lock -> opportunistic cleanup (>48h) ->
--     sliding-window counts -> (over limit ? return 'limited' WITHOUT
--     inserting anything : insert fos_orders row + rate row together).
--   * The quota is therefore consumed ONLY when the order row is created;
--     if the order insert fails, the whole transaction (including the
--     rate row) rolls back. Over-limit requests create neither row.
--   * Returns TABLE(status, order_code): 'created' + generated order code,
--     or 'limited' + NULL.
--   * ip_hash is HMAC-SHA-256 hex (64 chars) of the normalized client IP
--     (full IPv4 / IPv6 /64 prefix), keyed by FOS_RATE_HMAC_KEY.
--     Raw IP addresses are never stored.
--   * Limits: 5 accepted per sliding 1 hour, 20 per sliding 24 hours.
--   * Retention: fos_rate_log_cleanup() deletes rows OLDER than 48h.
--     It runs opportunistically inside every RPC call AND hourly via
--     pg_cron job 'fos_rate_log_cleanup_hourly' (minute 7). If the
--     hourly job keeps running, the worst case (row created just
--     after a run) is deletion at the first run where age exceeds
--     48h, i.e. at age < 49h -- within the <=72h ceiling even if
--     orders stop arriving. That bound assumes the scheduler keeps
--     executing: a pg_cron outage longer than the ~23h safety margin
--     can push actual retention past 72h, so a one-time check that
--     the job exists is NOT a permanent guarantee. The privacy text
--     therefore uses conditional wording; do NOT restore an absolute
--     <=72h claim unless real monitoring/alerting with a tested
--     response procedure is implemented and verified. (Pairing a
--     72h threshold with daily runs could reach ~96h; do not regress.)
--   * RLS enabled with no policies; only service_role can reach the data
--     or execute the function. anon/authenticated are revoked.

drop function if exists public.fos_rate_limit_consume(text);

create table if not exists public.fos_rate_log (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists fos_rate_log_ip_time_idx
  on public.fos_rate_log (ip_hash, created_at desc);

create index if not exists fos_rate_log_created_idx
  on public.fos_rate_log (created_at);

alter table public.fos_rate_log enable row level security;

create or replace function public.fos_rate_log_cleanup()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted bigint;
begin
  delete from public.fos_rate_log
  where created_at < clock_timestamp() - interval '48 hours';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

create or replace function public.fos_create_order_consume_rate(
  p_ip_hash text,
  p_plan text,
  p_buyer_name text,
  p_buyer_email text,
  p_note text
)
returns table (status text, order_code text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_1h integer;
  v_24h integer;
  v_chars text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  v_num bigint;
  v_code text;
  v_order_code text;
  v_attempt integer;
begin
  if p_ip_hash is null or length(p_ip_hash) <> 64 then
    return query select 'limited'::text, null::text;
    return;
  end if;

  -- Serialize per fingerprint for the duration of this transaction.
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 0));

  -- Timestamp AFTER acquiring the lock: both the counting decision and
  -- the recorded row use the post-wait time, never a stale pre-lock one.
  v_now := clock_timestamp();

  -- Opportunistic cleanup (the scheduled bound depends on the hourly
  -- cron job; see the retention note in the header).
  perform public.fos_rate_log_cleanup();

  select count(*) into v_1h
  from public.fos_rate_log
  where ip_hash = p_ip_hash
    and created_at > v_now - interval '1 hour';

  select count(*) into v_24h
  from public.fos_rate_log
  where ip_hash = p_ip_hash
    and created_at > v_now - interval '24 hours';

  if v_1h >= 5 or v_24h >= 20 then
    return query select 'limited'::text, null::text;
    return;
  end if;

  -- Generate a FOS-XXXXXX code (base36, 6 chars) and insert the order.
  -- Retried only on a code collision (unique_violation); any other
  -- failure propagates and rolls back the whole transaction, so the
  -- quota below is NOT consumed when order creation fails.
  for v_attempt in 1..5 loop
    v_num := floor(random() * 2176782336)::bigint;
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(v_chars, (v_num % 36)::int + 1, 1);
      v_num := v_num / 36;
    end loop;
    v_order_code := 'FOS-' || v_code;
    begin
      insert into public.fos_orders (order_code, plan, buyer_name, buyer_email, note)
      values (v_order_code, p_plan, p_buyer_name, p_buyer_email, p_note);
      exit;
    exception when unique_violation then
      if v_attempt = 5 then raise; end if;
    end;
  end loop;

  -- Same transaction: record the consumed quota unit.
  insert into public.fos_rate_log (ip_hash, created_at)
  values (p_ip_hash, v_now);

  return query select 'created'::text, v_order_code;
  return;
end;
$$;

revoke all on function public.fos_create_order_consume_rate(text, text, text, text, text) from public;
revoke all on function public.fos_create_order_consume_rate(text, text, text, text, text) from anon, authenticated;
grant execute on function public.fos_create_order_consume_rate(text, text, text, text, text) to service_role;

revoke all on function public.fos_rate_log_cleanup() from public;
revoke all on function public.fos_rate_log_cleanup() from anon, authenticated;
grant execute on function public.fos_rate_log_cleanup() to service_role;

-- Hourly scheduled cleanup: when it keeps running, it bounds retention
-- below 49h even when no orders arrive. Guarded so the migration still
-- succeeds if pg_cron is unavailable (then only opportunistic cleanup
-- applies and the privacy text must keep its conditional wording;
-- an absolute <=72h claim requires verified monitoring/response).
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'fos_rate_log_cleanup_hourly';
  perform cron.schedule('fos_rate_log_cleanup_hourly', '7 * * * *', 'select public.fos_rate_log_cleanup()');
exception when others then
  raise notice 'pg_cron unavailable, hourly cleanup not scheduled: %', sqlerrm;
end;
$$;
