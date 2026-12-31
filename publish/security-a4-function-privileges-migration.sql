-- Security batch A4 (isolated preparation) — SECURITY DEFINER function ACLs.
--
-- STATUS: PREPARED ONLY. DO NOT APPLY without a separate explicit approval
-- after ChatGPT review. Nothing in this file has been run against the live
-- Supabase project; function grants on the live database are unchanged.
--
-- Finding addressed (audit A4): of the 13 SECURITY DEFINER functions in
-- public (all owned by postgres, re-verified read-only for this batch),
-- six carry excessive EXECUTE grants from PUBLIC (ACL grantee OID 0) and
-- anon on top of the intended authenticated/service_role access:
--   create_connection(text), export_my_data(), handle_new_user(),
--   mark_messages_read(uuid), open_sealed_letter(uuid), rls_auto_enable().
-- Their bodies are auth.uid()-guarded or caller-id-filtered (trigger/event
-- functions fire by system mechanism), so anonymous exploitation is not
-- confirmed -- but the standing PUBLIC/anon EXECUTE is pure excess surface
-- and is removed here as defense in depth. Effective EXECUTE was verified
-- live with has_function_privilege for anon/authenticated/service_role/
-- postgres (anon=TRUE exactly on these six plus lookup_invite below).
--
-- Deliberately NOT touched by this file, with reasons:
--   * lookup_invite(text): EXECUTE from anon is its intended pre-login
--     path today, and its live body returns (id, owner_id, display_name,
--     email) for any unused/unexpired token hash (re-read live for this
--     batch; the email column is the audit's P1 conditional disclosure).
--     Whether anonymous callers should receive display_name only, or any
--     data before authentication, is a product decision; this batch
--     documents the exposure and changes nothing about lookup_invite.
--   * note_shared_with_me(uuid): already restricted to
--     authenticated/service_role, and its body/EXECUTE hardening is owned
--     by the separate prepared Batch 1 migration -- excluded here to avoid
--     double-handling the same function.
--   * can_message, can_see_profile, consume_invite, is_connected: already
--     restricted to authenticated/service_role. No change.
--   * seed_original_letters(text): already service_role-only. No change
--     (its documented removal-after-seeding remains an operational P3).
--   * search_path: 11 functions pin search_path=public, rls_auto_enable
--     pins pg_catalog,pg_temp, seed_original_letters pins public,auth.
--     Tightening to search_path='' needs a per-function body audit in
--     staging (unqualified references) and is recorded as a staged
--     recommendation in TASKS.md, not applied here.
--   * CREATE on schema public: already clean -- live has_schema_privilege
--     shows CREATE denied for anon/authenticated/service_role and USAGE
--     only (owner pg_database_owner; PUBLIC holds USAGE only, ACL OID 0).
--     Nothing to revoke; the local test asserts this state.
--   * Trigger linkage (read-only, this batch): handle_new_user is bound
--     to the single enabled trigger on_auth_user_created AFTER INSERT ON
--     auth.users (relation owner supabase_auth_admin, function owner
--     postgres); rls_auto_enable is bound to the single enabled event
--     trigger ensure_rls ON ddl_command_end (owner postgres). No new
--     trigger was created on the live database for this preparation.
--
-- Execution contract (required for any future approved application):
--   * Run this entire file inside ONE transaction (e.g.
--     `psql --single-transaction -f <this file>` or an equivalent atomic
--     runner). Do not split the statements manually.
--   * Re-run the read-only catalog checks below immediately before any
--     future application: function ACLs (proacl, PUBLIC = grantee OID 0),
--     effective EXECUTE (has_function_privilege), owners, proconfig
--     (search_path), prosecdef inventory, and schema public privileges
--     (has_schema_privilege CREATE/USAGE). Any drift (new DEFINER
--     functions, new grants, new memberships conferring EXECUTE) must be
--     folded into the revocation list before proceeding.
--   * Trigger/event functions (handle_new_user, rls_auto_enable): caller
--     EXECUTE is not what fires them (the system invokes them), and the
--     local test proves a trigger function still fires for an authenticated
--     writer after PUBLIC/anon EXECUTE is revoked; nevertheless verify
--     both mechanisms once on a hosted staging project before any live
--     application, as with all prior batches.
--
-- Pre-apply read-only catalog checks (SELECT only; safe to run anytime):
--   select p.proname, pg_get_function_identity_arguments(p.oid) as args,
--          p.proowner::regrole::text as owner, p.proconfig
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'public' and p.prosecdef
--   order by p.proname, args;
--
--   select p.proname, x.grantee, x.privilege_type
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
--   where n.nspname = 'public' and p.prosecdef
--   order by p.proname, x.grantee, x.privilege_type;
--
--   select r.rolname, p.proname,
--          has_function_privilege(r.rolname, p.oid, 'EXECUTE') as can_execute
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   cross join (values ('anon'),('authenticated'),('service_role'),('postgres')) r(rolname)
--   where n.nspname = 'public' and p.prosecdef
--   order by p.proname, r.rolname;
--
-- Reversal (only if a future applied change must be undone deliberately):
--   grant execute on function public.create_connection(text),
--     public.export_my_data(), public.handle_new_user(),
--     public.mark_messages_read(uuid), public.open_sealed_letter(uuid),
--     public.rls_auto_enable() to public, anon;

-- The six excessive DEFINER functions: strip PUBLIC (OID 0) and anon,
-- pin the intended authenticated/service_role access explicitly (already
-- held today; granting again is a no-op that documents intent).
revoke execute on function public.create_connection(text) from public, anon;
grant execute on function public.create_connection(text) to authenticated, service_role;

revoke execute on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated, service_role;

-- No direct-caller grant is added for the two trigger-mechanism functions:
-- handle_new_user fires only via the on_auth_user_created trigger on
-- auth.users (single bound trigger, enabled, verified read-only for this
-- batch); trigger firing does not use caller EXECUTE. Any pre-existing
-- authenticated grant is left exactly as-is; postgres/service_role are
-- untouched.
revoke execute on function public.handle_new_user() from public, anon;

revoke execute on function public.mark_messages_read(uuid) from public, anon;
grant execute on function public.mark_messages_read(uuid) to authenticated, service_role;

revoke execute on function public.open_sealed_letter(uuid) from public, anon;
grant execute on function public.open_sealed_letter(uuid) to authenticated, service_role;

-- Same for the event-trigger function: rls_auto_enable fires only via the
-- ensure_rls event trigger on ddl_command_end (single bound event trigger,
-- enabled, verified read-only for this batch). No direct-caller grant is
-- added; its one dynamic EXECUTE format(...) over the catalog
-- object_identity with search_path pinned to pg_catalog, pg_temp is
-- noted in TASKS.md and not changed here.
revoke execute on function public.rls_auto_enable() from public, anon;
