-- Security batch 1 (A2/A3): shared_notes ownership enforcement.
-- STATUS: PREPARED ONLY — DO NOT APPLY to any live database without a
-- separate approved change, staging validation, and the preflight below.
--
-- Why: shared_notes_update_own previously checked only
-- owner_id = auth.uid() in USING/WITH CHECK, so a share owner could
-- UPDATE note_id to point at another user's note. The helper
-- note_shared_with_me() also trusted any (note_id, shared_with) row
-- without verifying that the share owner owns the note.
--
-- Execution contract: apply this ENTIRE file in ONE transaction only
-- (for example `psql --single-transaction -f <this-file>`, or a runner
-- that wraps the whole file atomically). Do not split statements by
-- hand: if step 3 fails, the transaction rolls back steps 1-2 as well,
-- so no partial hardening remains.
--
-- Live-catalog verification (2026-12-30, read-only): the current
-- single-column FK is shared_notes_note_id_fkey
-- (FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE).
-- notes has only its PK on (id), so step 3 creates the required
-- unique index on notes(id, user_id) before adding the composite FK.
--
-- Preflight (read-only; run before applying in a target environment):
--   select count(*) as mismatched_shares
--   from public.shared_notes s
--   join public.notes n on n.id = s.note_id
--   where s.owner_id <> n.user_id;
-- If this is > 0, quarantine/delete those rows first: step 3 will fail
-- validation until the data is clean, and the single transaction will
-- roll back rather than leave steps 1-2 half-applied.

-- 1) UPDATE policy: mirror the INSERT ownership check.
drop policy if exists shared_notes_update_own on public.shared_notes;
create policy shared_notes_update_own on public.shared_notes
  for update to authenticated
  using (owner_id = auth.uid())
  with check (
    owner_id = auth.uid()
    and exists (
      select 1
      from public.notes n
      where n.id = shared_notes.note_id
        and n.user_id = auth.uid()
    )
  );

-- 2) Helper: a share grants access only when its owner owns the note.
-- SECURITY DEFINER / FORCE RLS: live notes has FORCE row level security,
-- but the function owner is postgres with BYPASSRLS=true (verified in
-- pg_roles), so the definer-side join reads notes/shared_notes as the
-- owner instead of being filtered by the caller's policies or recursing
-- through notes_select_own_or_shared. Every decision still keys to
-- auth.uid() (the caller), the function returns only a boolean, uses a
-- fixed search_path=public, and contains no dynamic SQL. If the owner
-- role is ever changed to a non-BYPASSRLS role, retest under FORCE RLS
-- before relying on this helper.
create or replace function public.note_shared_with_me(p_note uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.shared_notes s
    join public.notes n on n.id = s.note_id
    where s.note_id = p_note
      and s.shared_with = auth.uid()
      and s.owner_id = n.user_id
  );
$function$;

revoke all on function public.note_shared_with_me(uuid) from public;
revoke all on function public.note_shared_with_me(uuid) from anon;
grant execute on function public.note_shared_with_me(uuid)
  to authenticated, service_role;

-- 3) Integrity defense in depth: (note_id, owner_id) must reference a
-- note owned by owner_id, even for callers that bypass RLS.
create unique index if not exists notes_id_user_uidx
  on public.notes (id, user_id);

alter table public.shared_notes
  drop constraint if exists shared_notes_note_id_fkey;
alter table public.shared_notes
  drop constraint if exists shared_notes_note_owner_fk;
alter table public.shared_notes
  add constraint shared_notes_note_owner_fk
  foreign key (note_id, owner_id)
  references public.notes (id, user_id)
  on delete cascade;
