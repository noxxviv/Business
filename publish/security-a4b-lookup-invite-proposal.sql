-- Security batch A4b (PROPOSAL ONLY) -- minimize pre-authentication invite data.
--
-- STATUS: DECISION REQUIRED / PREPARED ONLY. DO NOT APPLY without (1) an
-- explicit owner product decision (see TASKS.md A4b section) and (2)
-- coordination with the external application that calls lookup_invite --
-- that caller does NOT live in this repository (no lookup_invite call site
-- exists under site/ or publish/), so the registration flow it feeds
-- (whether the email is needed pre-login, e.g. to pre-fill a sign-in form)
-- must be confirmed with its owner before any application. Nothing here
-- has been run against the live Supabase project.
--
-- Current live behavior (re-read read-only for this batch):
--   public.lookup_invite(p_token_hash text)
--     RETURNS TABLE(id uuid, owner_id uuid, display_name text, email text)
--     SECURITY DEFINER, search_path = public, EXECUTE granted to anon,
--     authenticated, service_role.
--   Body: returns the row when token_hash matches, used_at IS NULL and
--   expires_at > now(). Any anonymous caller presenting a valid, unused,
--   unexpired hash learns the inviter's email and internal ids before any
--   authentication. Expiry and single-use are enforced in the body; token
--   generation entropy, attempt throttling and any caller-side logging of
--   the raw token are outside this repository (SOURCE UNVERIFIED here).
--
-- Adjacent finding (documented, deliberately NOT in this file): the
-- invites TABLE itself carries the full eight table privileges for anon
-- and authenticated (A1-pattern excess), governed today only by the
-- invites_owner_rw RLS policy (authenticated). Truncating it as anon
-- would not be stopped by RLS. Tightening invites table grants belongs
-- in a separate A1-extension migration, not merged into this proposal.
--
-- This proposal is ADDITIVE only: it creates a minimized pre-auth lookup
-- and does not alter lookup_invite, its ACL, or any data. Phase 2 (only
-- after the external caller is migrated and verified) would revoke anon
-- EXECUTE on lookup_invite or remove its email/owner_id columns -- that
-- revocation is intentionally NOT included below.
--
-- Recommended default (safe choice if the owner does not decide
-- otherwise): pre-authentication callers receive display_name (+ expiry)
-- only; email and internal ids are returned solely on authenticated
-- paths or not at all. Rationale: nothing in this repository needs the
-- email pre-login, and every extra identifier returned pre-auth is
-- enumeration surface. Carried risk of the display_name itself (it can
-- still be non-public) is documented in TASKS.md A4b.

create or replace function public.lookup_invite_public(p_token_hash text)
returns table(display_name text, expires_at timestamptz)
language sql
stable
security definer
set search_path to 'public'
as $function$
  select i.display_name, i.expires_at
    from public.invites i
   where i.token_hash = p_token_hash
     and i.used_at is null
     and i.expires_at > now()
   limit 1;
$function$;

revoke execute on function public.lookup_invite_public(text) from public;
grant execute on function public.lookup_invite_public(text) to anon, authenticated, service_role;
