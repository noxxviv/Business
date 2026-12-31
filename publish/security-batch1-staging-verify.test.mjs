// Security batch 1 final verification — local staging-like PostgreSQL (PGlite).
// Run from repo root:
//   npm i --no-save @electric-sql/pglite
//   node publish/security-batch1-staging-verify.test.mjs
//
// Production-like properties modeled here (all synthetic, local only):
//   * anon/authenticated: NOLOGIN, no BYPASSRLS (like Supabase roles)
//   * service_role + helper owner: BYPASSRLS
//   * notes: FORCE ROW LEVEL SECURITY; shared_notes: RLS enabled
//   * note_shared_with_me: SECURITY DEFINER owned by a BYPASSRLS role
// Scenarios:
//   S (success): apply the prepared migration inside ONE transaction.
//   F (failure): same, but a pre-existing mismatched share row makes the
//                composite FK fail; the transaction must roll back fully.

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATION = process.env.RL_MIGRATION ||
  fileURLToPath(new URL('./security-batch1-shared-notes-migration.sql', import.meta.url));
const MIGRATION_SQL = readFileSync(MIGRATION, 'utf8');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const R = '44444444-4444-4444-8444-444444444444';
const NOTE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SHARE_A_C = 'c1111111-1111-4111-8111-111111111111';
const SHARE_BAD = 'c3333333-3333-4333-8333-333333333333';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

async function buildDb(withBadRow) {
  const db = new PGlite();
  for (const sql of [
    'create role anon nologin',
    'create role authenticated nologin',
    'create role service_role nologin bypassrls',
    'create role fn_owner nologin bypassrls',
  ]) { try { await db.exec(sql); } catch (e) { /* exists in this instance */ } }

  await db.exec(`
    create schema if not exists auth;
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('arena_test.user_id', true), '')::uuid
    $$;
    grant usage on schema auth to fn_owner, authenticated, anon, service_role;
    grant execute on function auth.uid() to fn_owner, authenticated, anon, service_role;
    grant usage on schema public to fn_owner;

    create table public.profiles (id uuid primary key);
    create table public.notes (
      id uuid primary key,
      user_id uuid not null references public.profiles(id),
      title text not null default '',
      deleted_at timestamptz,
      is_archived boolean not null default false
    );
    alter table public.notes enable row level security;
    alter table public.notes force row level security;

    create table public.shared_notes (
      id uuid primary key default gen_random_uuid(),
      note_id uuid not null references public.notes(id) on delete cascade,
      owner_id uuid not null references public.profiles(id),
      shared_with uuid not null references public.profiles(id),
      allow_comments boolean not null default true,
      message text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check (owner_id <> shared_with),
      unique (note_id, shared_with)
    );
    alter table public.shared_notes enable row level security;

    create or replace function public.note_shared_with_me(p_note uuid)
    returns boolean language sql stable security definer
    set search_path to 'public'
    as $fn$ select exists (
      select 1 from public.shared_notes s
      where s.note_id = p_note and s.shared_with = auth.uid()
    ); $fn$;
    alter function public.note_shared_with_me(uuid) owner to fn_owner;
    revoke all on function public.note_shared_with_me(uuid) from public;
    revoke all on function public.note_shared_with_me(uuid) from anon;
    grant execute on function public.note_shared_with_me(uuid) to authenticated, service_role;
    grant select on public.notes, public.shared_notes to fn_owner;

    create policy notes_select_own_or_shared on public.notes for select to authenticated
      using ((user_id = auth.uid()) or ((deleted_at is null) and (not is_archived) and public.note_shared_with_me(id)));
    create policy notes_insert_own on public.notes for insert to authenticated
      with check (user_id = auth.uid());
    create policy notes_update_own on public.notes for update to authenticated
      using (user_id = auth.uid()) with check (user_id = auth.uid());
    create policy notes_delete_own on public.notes for delete to authenticated
      using (user_id = auth.uid());

    create policy shared_notes_select on public.shared_notes for select to authenticated
      using ((owner_id = auth.uid()) or (shared_with = auth.uid()));
    create policy shared_notes_insert_own on public.shared_notes for insert to authenticated
      with check ((owner_id = auth.uid()) and exists (
        select 1 from public.notes n
        where n.id = shared_notes.note_id and n.user_id = auth.uid()));
    create policy shared_notes_update_own on public.shared_notes for update to authenticated
      using (owner_id = auth.uid()) with check (owner_id = auth.uid());
    create policy shared_notes_delete_own on public.shared_notes for delete to authenticated
      using (owner_id = auth.uid());

    grant select, insert, update, delete on public.profiles, public.notes, public.shared_notes
      to authenticated, service_role;
    grant select on public.profiles, public.notes, public.shared_notes to anon;

    insert into public.profiles(id) values ('${A}'), ('${B}'), ('${C}'), ('${R}');
    insert into public.notes(id, user_id, title) values
      ('${NOTE_A}', '${A}', 'A note'),
      ('${NOTE_B}', '${B}', 'B secret');
    insert into public.shared_notes(id, note_id, owner_id, shared_with) values
      ('${SHARE_A_C}', '${NOTE_A}', '${A}', '${C}')
      ${withBadRow ? `, ('${SHARE_BAD}', '${NOTE_B}', '${A}', '${R}')` : ''};
  `);
  return db;
}

const setUser = async (db, uuid) => {
  await db.query("select set_config('arena_test.user_id', $1, false)", [uuid || '']);
};
async function asRole(db, role, uuid, fn) {
  await setUser(db, uuid);
  await db.exec(`set role ${role}`);
  try { return await fn(); }
  finally { await db.exec('reset role'); await setUser(db, null); }
}
async function mustThrow(fn) {
  try { await fn(); return false; } catch (e) { return true; }
}
async function applyInOneTransaction(db) {
  await db.exec('begin');
  try {
    await db.exec(MIGRATION_SQL);
    await db.exec('commit');
    return { ok: true };
  } catch (e) {
    try { await db.exec('rollback'); } catch (_) { /* already rolled back */ }
    return { ok: false, error: String(e?.message || e) };
  }
}
const policyWithCheck = async (db) =>
  (await db.query("select with_check from pg_policies where tablename='shared_notes' and policyname='shared_notes_update_own'")).rows[0]?.with_check || '';
const fnDef = async (db) =>
  (await db.query("select pg_get_functiondef(p.oid) as d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='note_shared_with_me'")).rows[0]?.d || '';
const hasIndex = async (db, name) =>
  Number((await db.query('select count(*)::int c from pg_indexes where schemaname=$1 and indexname=$2', ['public', name])).rows[0].c) > 0;
const hasConstraint = async (db, name) =>
  Number((await db.query('select count(*)::int c from pg_constraint where conname=$1', [name])).rows[0].c) > 0;

// ---- Scenario S: success inside one transaction (DEFINER + FORCE RLS) ----
{
  const db = await buildDb(false);
  const forced = (await db.query("select relforcerowsecurity as f from pg_class where relname='notes'")).rows[0].f;
  check('S staging models FORCE RLS on notes', forced === true);
  const res = await applyInOneTransaction(db);
  check('S migration commits as one transaction', res.ok === true, res.error || '');
  const wc = await policyWithCheck(db);
  check('S update policy hardened', wc.includes('EXISTS') && wc.includes('n.user_id = auth.uid()'), wc);
  check('S helper hardened with owner match', (await fnDef(db)).includes('s.owner_id = n.user_id'));
  check('S composite FK + unique index present',
    (await hasConstraint(db, 'shared_notes_note_owner_fk')) &&
    !(await hasConstraint(db, 'shared_notes_note_id_fkey')) &&
    (await hasIndex(db, 'notes_id_user_uidx')));
  const cHelper = await asRole(db, 'authenticated', C, async () =>
    (await db.query('select public.note_shared_with_me($1) as v', [NOTE_A])).rows[0].v);
  const rHelper = await asRole(db, 'authenticated', R, async () =>
    (await db.query('select public.note_shared_with_me($1) as v', [NOTE_A])).rows[0].v);
  check('S DEFINER helper works under FORCE RLS, scoped to caller', cHelper === true && rHelper === false);
  const anonBlocked = await mustThrow(() =>
    asRole(db, 'anon', null, async () => { await db.query('select public.note_shared_with_me($1) as v', [NOTE_A]); }));
  check('S anon EXECUTE denied', anonBlocked);
  const cNotes = await asRole(db, 'authenticated', C, async () =>
    Number((await db.query('select count(*)::int c from public.notes where id=$1', [NOTE_A])).rows[0].c));
  const cVictim = await asRole(db, 'authenticated', C, async () =>
    Number((await db.query('select count(*)::int c from public.notes where id=$1', [NOTE_B])).rows[0].c));
  check('S legit shared read works, victim note hidden', cNotes === 1 && cVictim === 0);
}

// ---- Scenario F: FK failure rolls back everything ----
{
  const db = await buildDb(true);
  const res = await applyInOneTransaction(db);
  check('F migration fails on mismatched legacy row', res.ok === false);
  const wc = await policyWithCheck(db);
  check('F policy rolled back to pre-fix', !wc.includes('EXISTS') && wc.includes('owner_id = auth.uid()'), wc);
  check('F helper rolled back to pre-fix', !(await fnDef(db)).includes('s.owner_id = n.user_id'));
  check('F index/FK changes rolled back',
    !(await hasIndex(db, 'notes_id_user_uidx')) &&
    !(await hasConstraint(db, 'shared_notes_note_owner_fk')) &&
    (await hasConstraint(db, 'shared_notes_note_id_fkey')));
  const badStill = Number((await db.query('select count(*)::int c from public.shared_notes where id=$1', [SHARE_BAD])).rows[0].c);
  const legitStill = Number((await db.query('select count(*)::int c from public.shared_notes where id=$1', [SHARE_A_C])).rows[0].c);
  check('F pre-existing rows untouched by rollback', badStill === 1 && legitStill === 1);
}

console.log(`\nSTAGING_VERIFY: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
