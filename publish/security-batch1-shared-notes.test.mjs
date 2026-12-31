// Security batch 1 tests (A2/A3) — synthetic data only, local PGlite.
// Run from repo root:
//   npm i --no-save @electric-sql/pglite
//   node publish/security-batch1-shared-notes.test.mjs
// This mirrors the live notes/shared_notes RLS shape, applies the
// PREPARED migration file, and asserts that a share owner cannot relink
// a share row to another user's note. No live database is touched.

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATION = process.env.RL_MIGRATION ||
  fileURLToPath(new URL('./security-batch1-shared-notes-migration.sql', import.meta.url));

const A = '11111111-1111-4111-8111-111111111111'; // attacker / share owner
const B = '22222222-2222-4222-8222-222222222222'; // victim note owner
const C = '33333333-3333-4333-8333-333333333333'; // third recipient
const R = '44444444-4444-4444-8444-444444444444'; // existing recipient variant
const NOTE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTE_A2 = 'abababab-abab-4bab-8bab-abababababab';
const NOTE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SHARE_A_C = 'c1111111-1111-4111-8111-111111111111';
const SHARE_A_R = 'c2222222-2222-4222-8222-222222222222';

const db = new PGlite();
for (const r of ['anon', 'authenticated', 'service_role']) {
  try { await db.exec(`create role ${r} nologin;`); } catch (e) { /* exists */ }
}

await db.exec(`
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('arena_test.user_id', true), '')::uuid
  $$;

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

  -- Pre-fix helper (mirrors the vulnerable live shape).
  create or replace function public.note_shared_with_me(p_note uuid)
  returns boolean language sql stable security definer
  set search_path to 'public'
  as $fn$ select exists (
    select 1 from public.shared_notes s
    where s.note_id = p_note and s.shared_with = auth.uid()
  ); $fn$;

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
    ('${NOTE_A2}', '${A}', 'A second note'),
    ('${NOTE_B}', '${B}', 'B secret');
  insert into public.shared_notes(id, note_id, owner_id, shared_with) values
    ('${SHARE_A_C}', '${NOTE_A}', '${A}', '${C}'),
    ('${SHARE_A_R}', '${NOTE_A2}', '${A}', '${R}');
`);

// Apply the prepared batch-1 migration (clean synthetic data).
await db.exec(readFileSync(MIGRATION, 'utf8'));

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

async function setUser(uuid) {
  await db.query("select set_config('arena_test.user_id', $1, false)", [uuid || '']);
}
async function asRole(role, uuid, fn) {
  await setUser(uuid);
  await db.exec(`set role ${role}`);
  try { return await fn(); }
  finally { await db.exec('reset role'); await setUser(null); }
}
async function mustThrow(fn) {
  try { await fn(); return false; } catch (e) { return true; }
}
const countNotesAs = async (user, noteId) =>
  asRole('authenticated', user, async () =>
    Number((await db.query('select count(*)::int c from public.notes where id = $1', [noteId])).rows[0].c));
const shareRow = async (id) =>
  (await db.query('select note_id, owner_id, shared_with, message from public.shared_notes where id = $1', [id])).rows[0];
const shareCountForNote = async (noteId) =>
  Number((await db.query('select count(*)::int c from public.shared_notes where note_id = $1', [noteId])).rows[0].c);

// M1: definitions actually changed (policy + helper + composite FK).
const pol = (await db.query(
  "select with_check from pg_policies where tablename='shared_notes' and policyname='shared_notes_update_own'")).rows[0];
check('M1 update policy requires owned note',
  !!pol && pol.with_check.includes('EXISTS') && pol.with_check.includes('n.user_id = auth.uid()'),
  pol?.with_check || 'missing');
const fnDef = Number((await db.query(
  "select count(*)::int c from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='note_shared_with_me' and pg_get_functiondef(p.oid) like '%s.owner_id = n.user_id%'")).rows[0].c);
const execPrivs = (await db.query(`
  select has_function_privilege('anon', 'public.note_shared_with_me(uuid)', 'EXECUTE') as anon_exec,
         has_function_privilege('authenticated', 'public.note_shared_with_me(uuid)', 'EXECUTE') as auth_exec,
         has_function_privilege('service_role', 'public.note_shared_with_me(uuid)', 'EXECUTE') as service_exec
`)).rows[0];
const anonExecBlocked = await mustThrow(() =>
  asRole('anon', null, async () => {
    await db.query('select public.note_shared_with_me($1) as v', [NOTE_A]);
  }));
const cHelper = await asRole('authenticated', C, async () =>
  (await db.query('select public.note_shared_with_me($1) as v', [NOTE_A])).rows[0].v);
const rHelper = await asRole('authenticated', R, async () =>
  (await db.query('select public.note_shared_with_me($1) as v', [NOTE_A])).rows[0].v);
check('M1 helper requires owner match + EXECUTE scope',
  fnDef === 1 && execPrivs.anon_exec === false && execPrivs.auth_exec === true && execPrivs.service_exec === true && anonExecBlocked && cHelper === true && rHelper === false,
  JSON.stringify(execPrivs));
const fk = Number((await db.query(
  "select count(*)::int c from pg_constraint where conname='shared_notes_note_owner_fk'")).rows[0].c);
check('M1 composite FK present', fk === 1);

// M2: direct insert of another user's note is still rejected.
const insertBlocked = await mustThrow(() =>
  asRole('authenticated', A, async () => {
    await db.query('insert into public.shared_notes(note_id, owner_id, shared_with) values ($1,$2,$3)', [NOTE_B, A, C]);
  }));
check('M2 direct insert to victim note rejected', insertBlocked && (await shareCountForNote(NOTE_B)) === 0);

// M3: relink own share row to victim note is rejected and row is unchanged.
const before1 = await shareRow(SHARE_A_C);
const relink1 = await mustThrow(() =>
  asRole('authenticated', A, async () => {
    await db.query('update public.shared_notes set note_id = $1, shared_with = $2 where id = $3', [NOTE_B, C, SHARE_A_C]);
  }));
const after1 = await shareRow(SHARE_A_C);
check('M3 relink to victim note rejected',
  !!relink1 && after1.note_id === before1.note_id && after1.shared_with === before1.shared_with);

// M4: variant keeping an existing recipient is also rejected.
const before2 = await shareRow(SHARE_A_R);
const relink2 = await mustThrow(() =>
  asRole('authenticated', A, async () => {
    await db.query('update public.shared_notes set note_id = $1 where id = $2', [NOTE_B, SHARE_A_R]);
  }));
const after2 = await shareRow(SHARE_A_R);
check('M4 relink keeping recipient rejected',
  !!relink2 && after2.note_id === before2.note_id && after2.shared_with === before2.shared_with);

// M5: legitimate updates on own-note shares still work.
let legitOk = true;
try {
  await asRole('authenticated', A, async () => {
    await db.query('update public.shared_notes set message = $1, allow_comments = false where id = $2', ['ok', SHARE_A_C]);
  });
} catch (e) { legitOk = false; }
const afterLegit = await shareRow(SHARE_A_C);
check('M5 legitimate share update allowed', legitOk && afterLegit.message === 'ok' && afterLegit.note_id === NOTE_A);
check('M5 recipient still sees own shared note', (await countNotesAs(C, NOTE_A)) === 1);

// M6: after attack attempts, neither C nor R can read the victim note.
check('M6 third party cannot read victim note', (await countNotesAs(C, NOTE_B)) === 0);
check('M6 existing recipient cannot read victim note', (await countNotesAs(R, NOTE_B)) === 0);

// M7: legitimate victim share works; archive revokes shared read; recipient cannot edit content.
await asRole('authenticated', B, async () => {
  await db.query('insert into public.shared_notes(note_id, owner_id, shared_with) values ($1,$2,$3)', [NOTE_B, B, C]);
});
check('M7 legitimate share grants read', (await countNotesAs(C, NOTE_B)) === 1);
await asRole('authenticated', C, async () => {
  await db.query("update public.notes set title = 'hacked' where id = $1", [NOTE_B]);
});
const titleNow = (await db.query('select title from public.notes where id = $1', [NOTE_B])).rows[0].title;
check('M7 recipient cannot edit victim content', titleNow === 'B secret');
await asRole('authenticated', B, async () => {
  await db.query('update public.notes set is_archived = true where id = $1', [NOTE_B]);
});
check('M7 archive revokes shared read', (await countNotesAs(C, NOTE_B)) === 0);
await asRole('authenticated', B, async () => {
  await db.query('update public.notes set is_archived = false where id = $1', [NOTE_B]);
});
check('M7 unarchive restores legitimate shared read', (await countNotesAs(C, NOTE_B)) === 1);

// M8: composite FK blocks a mismatched row even bypassing RLS (superuser).
const fkBlocked = await mustThrow(async () => {
  await db.query('insert into public.shared_notes(note_id, owner_id, shared_with) values ($1,$2,$3)', [NOTE_B, A, R]);
});
check('M8 composite FK blocks mismatched row', fkBlocked);

// M9: legacy bad row (simulated by temporarily dropping FK) still grants
// nothing because the hardened helper requires owner match.
await db.exec('alter table public.shared_notes drop constraint shared_notes_note_owner_fk');
await db.query('insert into public.shared_notes(note_id, owner_id, shared_with) values ($1,$2,$3)', [NOTE_B, A, R]);
check('M9 legacy mismatched row grants no read', (await countNotesAs(R, NOTE_B)) === 0);
await db.query('delete from public.shared_notes where note_id = $1 and owner_id = $2 and shared_with = $3', [NOTE_B, A, R]);
await db.exec(`alter table public.shared_notes add constraint shared_notes_note_owner_fk
  foreign key (note_id, owner_id) references public.notes(id, user_id) on delete cascade`);
check('M9 cleanup restores FK cleanly', (await shareCountForNote(NOTE_B)) === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
