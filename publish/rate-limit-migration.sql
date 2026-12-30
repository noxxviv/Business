-- Rate limiting for the freelancer-os order endpoint (action=order only).
--
-- DEPLOYMENT ORDER (do NOT apply until the paired Edge Function update is
-- approved for release):
--   1. Create Supabase secret FOS_RATE_HMAC_KEY (random, >= 32 chars).
--   2. Apply this SQL to the project database.
--   3. Deploy the updated publish/edge-function.ts.
--   4. Verify: a 6th rapid order from one IP returns HTTP 429 and creates
--      no fos_orders row; orders resume after the window slides.
--
-- Design:
--   * Only ACCEPTED orders are recorded (one row per accepted request).
--   * ip_hash is HMAC-SHA-256 hex (64 chars) of the normalized client IP
--     (full IPv4 / IPv6 /64 prefix), keyed by FOS_RATE_HMAC_KEY.
--     Raw IP addresses are never stored.
--   * Check-and-record is atomic: pg_advisory_xact_lock serializes calls
--     per fingerprint inside the transaction, so concurrent requests
--     cannot all pass a limit they collectively exceed.
--   * Limits: 5 accepted per sliding 1 hour, 20 per sliding 24 hours.
--   * Retention: opportunistic cleanup on each call deletes rows older
--     than 72 hours (covers the 24h window with margin). The table stays
--     tiny at this store's scale.
--   * RLS enabled with no policies; only service_role (RPC caller and
--     function owner path) can reach the data. anon/authenticated cannot
--     call the RPC (execute revoked).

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

create or replace function public.fos_rate_limit_consume(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_1h integer;
  v_24h integer;
begin
  if p_ip_hash is null or length(p_ip_hash) <> 64 then
    return false;
  end if;

  -- Serialize per fingerprint for the duration of this transaction.
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 0));

  -- Opportunistic cleanup of expired measurement rows.
  delete from public.fos_rate_log
  where created_at < v_now - interval '72 hours';

  select count(*) into v_1h
  from public.fos_rate_log
  where ip_hash = p_ip_hash
    and created_at > v_now - interval '1 hour';

  select count(*) into v_24h
  from public.fos_rate_log
  where ip_hash = p_ip_hash
    and created_at > v_now - interval '24 hours';

  if v_1h >= 5 or v_24h >= 20 then
    return false;
  end if;

  insert into public.fos_rate_log (ip_hash, created_at)
  values (p_ip_hash, v_now);

  return true;
end;
$$;

revoke all on function public.fos_rate_limit_consume(text) from public;
revoke all on function public.fos_rate_limit_consume(text) from anon, authenticated;
grant execute on function public.fos_rate_limit_consume(text) to service_role;
