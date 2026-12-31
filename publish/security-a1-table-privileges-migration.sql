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
-- Live catalog evidence (read-only SELECTs, project ncgpyqstrnyljthfawbs,
-- PostgreSQL 17.12, re-read for this batch; direct ACL via aclexplode):
--   * All five tables are owned by postgres.
--   * ai_bridge_messages / fos_orders / fos_settings: anon, authenticated,
--     postgres and service_role each hold SELECT, INSERT, UPDATE, DELETE,
--     TRUNCATE, REFERENCES, TRIGGER, MAINTAIN. No PUBLIC grants exist.
--   * notes / shared_notes: authenticated, postgres and service_role each
--     hold the same eight. anon holds nothing on these two tables.
--
-- Effective-privilege evidence (has_table_privilege matrix, 80 rows,
-- roles anon/authenticated/service_role/postgres x five tables x the
-- administrative four): anon effective=TRUE on the three sensitive tables
-- and FALSE on notes/shared_notes; authenticated TRUE on all five;
-- service_role/postgres TRUE everywhere -- exactly matching the direct ACL.
-- Role-membership evidence (pg_auth_members, 9 rows touching these roles):
-- there is NO row in which anon or authenticated is the member of any role,
-- so neither role can acquire privileges by inheritance from another role.
-- The only memberships are outer roles (authenticator and
-- supabase_realtime_admin with inherit_option=false; postgres as admin) --
-- none of them grants anything INTO anon/authenticated. Column-level
-- evidence (pg_attribute.attacl aclexplode over the five tables): ZERO
-- column grants of any kind, so there is no column-level REFERENCES to
-- revoke. Conclusion: effective = direct (+ PUBLIC, of which there is
-- none) for anon/authenticated, hence revoking the direct administrative
-- four removes the administrative privileges effectively as well. PUBLIC is
-- nevertheless named in every REVOKE below so the effective path through
-- PUBLIC is closed formally even if a PUBLIC grant were to appear before a
-- future application (a no-op against today's catalog).
--
-- Minimal fix applied by this file: REVOKE only the four administrative
-- privileges (TRUNCATE, MAINTAIN, TRIGGER, REFERENCES), only from
-- anon/authenticated (plus PUBLIC, see above).
--   * No DML privilege (SELECT/INSERT/UPDATE/DELETE) is revoked anywhere.
--   * service_role and postgres are not targeted by any statement: their
--     direct ACL entries must be byte-identical before/after (the local
--     test proves this by ACL snapshot comparison, not merely by owner
--     has_table_privilege).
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
--     17.12 for this preparation, and this migration is exercised locally
--     on a real PostgreSQL 17.4 engine (PGlite 0.3.0); re-verify both the
--     version and the catalog state before applying.
--   * Re-run the read-only catalog checks below immediately before applying
--     and confirm the grantee sets still match; if new grants (including
--     column-level ones or new role memberships) appeared, extend the
--     revocations to cover them before proceeding.
--
-- Pre-apply read-only catalog checks (SELECT only; safe to run anytime):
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
--   select c.relname, a.attname, x.grantee::regrole::text, x.privilege_type
--   from pg_attribute a
--   join pg_class c on c.oid = a.attrelid
--   join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
--   cross join lateral aclexplode(a.attacl) x
--   where a.attacl is not null
--     and c.relname in ('ai_bridge_messages','fos_orders','fos_settings','notes','shared_notes')
--   order by 1, 2, 3, 4;
--
-- Reversal (only if a future applied change must be undone deliberately):
--   grant truncate, maintain, trigger, references
--     on public.ai_bridge_messages, public.fos_orders, public.fos_settings to anon, authenticated;
--   grant truncate, maintain, trigger, references
--     on public.notes, public.shared_notes to authenticated;

-- Sensitive tables: strip the administrative four from anon + authenticated
-- (and PUBLIC, which holds nothing today -- see header).
revoke truncate, maintain, trigger, references
  on public.ai_bridge_messages from anon, authenticated, public;

revoke truncate, maintain, trigger, references
  on public.fos_orders from anon, authenticated, public;

revoke truncate, maintain, trigger, references
  on public.fos_settings from anon, authenticated, public;

-- Notes tables: authenticated keeps its RLS-governed DML, loses only the
-- administrative four. (anon holds nothing on these tables today, so there
-- is nothing to revoke from it; the pre-apply checks above guard drift.)
revoke truncate, maintain, trigger, references
  on public.notes from authenticated, public;

revoke truncate, maintain, trigger, references
  on public.shared_notes from authenticated, public;
