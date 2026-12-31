-- Security batch A1 (isolated preparation) — table-privilege tightening.
--
-- STATUS: PREPARED ONLY. DO NOT APPLY without a separate explicit approval
-- after ChatGPT review. Nothing in this file has been run against the live
-- Supabase project; grants on the live database are unchanged.
--
-- Finding addressed (audit A1): the anon and authenticated roles hold the
-- full eight table privileges -- including the administrative TRUNCATE,
-- MAINTAIN, TRIGGER and REFERENCES -- on the sensitive tables
-- ai_bridge_messages, fos_orders and fos_settings. TRUNCATE is not governed
-- by row-level security, so today those roles could truncate the store and
-- bridge tables outright. On notes/shared_notes, authenticated likewise
-- holds the administrative four in addition to the DML its RLS policies need.
--
-- Live catalog evidence used (read-only SELECT on pg_class/aclexplode,
-- project ncgpyqstrnyljthfawbs, PostgreSQL 17.12, re-read for this batch):
--   * All five tables are owned by postgres.
--   * ai_bridge_messages / fos_orders / fos_settings: anon, authenticated,
--     postgres and service_role each hold SELECT, INSERT, UPDATE, DELETE,
--     TRUNCATE, REFERENCES, TRIGGER, MAINTAIN. No PUBLIC grants exist.
--   * notes / shared_notes: authenticated, postgres and service_role each
--     hold the same eight. anon holds nothing on these two tables.
--
-- Minimal fix applied by this file: REVOKE only the four administrative
-- privileges (TRUNCATE, MAINTAIN, TRIGGER, REFERENCES), only from the roles
-- that actually hold them today (anon/authenticated on the three sensitive
-- tables; authenticated on notes/shared_notes).
--   * No DML privilege (SELECT/INSERT/UPDATE/DELETE) is revoked anywhere.
--   * service_role and postgres are not mentioned at all: their privileges
--     are byte-for-byte untouched.
--   * On the sensitive tables RLS is enabled with no anon/authenticated
--     policies, so their retained DML grants still cannot reach rows; the
--     residual least-privilege question of the DML grants themselves is
--     documented in TASKS.md and deliberately left out of this minimal
--     administrative revocation.
--
-- Execution contract (required for any future approved application):
--   * Run this entire file inside ONE transaction (e.g.
--     `psql --single-transaction -f <this file>` or an equivalent atomic
--     runner). Do not split the statements manually; a failure anywhere
--     must roll back every revocation together.
--   * MAINTAIN requires PostgreSQL >= 17. The live engine was verified as
--     17.12 for this preparation; re-verify before applying.
--   * Re-run the read-only catalog check below immediately before applying
--     and confirm the grantee sets still match; if new grants appeared,
--     extend the revocations to cover them before proceeding.
--
-- Pre-apply read-only catalog check (SELECT only; safe to run anytime):
--   select c.relname as tbl,
--          x.grantee::regrole::text as grantee,
--          x.privilege_type as priv
--   from pg_class c
--   cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
--   join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
--   where c.relkind in ('r','p')
--     and c.relname in ('ai_bridge_messages','fos_orders','fos_settings','notes','shared_notes')
--     and x.privilege_type in ('TRUNCATE','MAINTAIN','TRIGGER','REFERENCES')
--   order by tbl, grantee, priv;
--
-- Reversal (only if a future applied change must be undone deliberately):
--   grant truncate, maintain, trigger, references
--     on public.ai_bridge_messages, public.fos_orders, public.fos_settings to anon, authenticated;
--   grant truncate, maintain, trigger, references
--     on public.notes, public.shared_notes to authenticated;

-- Sensitive tables: strip the administrative four from anon + authenticated.
revoke truncate, maintain, trigger, references
  on public.ai_bridge_messages from anon, authenticated;

revoke truncate, maintain, trigger, references
  on public.fos_orders from anon, authenticated;

revoke truncate, maintain, trigger, references
  on public.fos_settings from anon, authenticated;

-- Notes tables: authenticated keeps its RLS-governed DML, loses only the
-- administrative four. (anon holds nothing on these tables today, so there
-- is nothing to revoke from it; the pre-apply check above guards drift.)
revoke truncate, maintain, trigger, references
  on public.notes from authenticated;

revoke truncate, maintain, trigger, references
  on public.shared_notes from authenticated;
