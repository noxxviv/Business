// A1 isolated-batch local tests (synthetic data only, PGlite).
//
// Mirrors the live grant shape proven by read-only catalog SELECTs for this
// batch (owner postgres; anon+authenticated hold all eight table privileges
// on ai_bridge_messages/fos_orders/fos_settings; authenticated holds all
// eight on notes/shared_notes; service_role/postgres hold all eight
// everywhere; no PUBLIC grants), enables RLS like production, then applies
// the prepared migration inside one transaction and proves:
//   - anon/authenticated lose TRUNCATE/MAINTAIN/TRIGGER/REFERENCES,
//   - service_role and the owner keep every privilege,
//   - service_role application paths still work,
//   - authenticated keeps its RLS-governed DML on notes.
// Nothing here touches the live Supabase project.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('./security-a1-table-privileges-migration.sql', import.meta.url), 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name); }
}

const ADMIN = ['TRUNCATE', 'MAINTAIN', 'TRIGGER', 'REFERENCES'];
const ALL8 = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', ...ADMIN];
const SENSITIVE = ['ai_bridge_messages', 'fos_orders', 'fos_settings'];
const NOTES_TABLES = ['notes', 'shared_notes'];
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const db = new PGlite();

async function hasPriv(role, table, priv) {
  const r = await db.query('select has_table_privilege($1, $2, $3) as v', [role, 'public.' + table, priv]);
  return r.rows[0].v === true;
}
async function roleLacksAdmin(role, tables) {
  for (const t of tables) for (const p of ADMIN) if (await hasPriv(role, t, p)) return false;
  return true;
}
async function roleKeepsAll(role, tables) {
  for (const t of tables) for (const p of ALL8) if (!(await hasPriv(role, t, p))) return false;
  return true;
}
async function countOf(sql) {
  const r = await db.query(sql);
  return Number(r.rows[0].n);
}
async function expectDenied(sql) {
  try { await db.exec(sql); return false; }
  catch (e) { return /permission denied/i.test(String(e && e.message || e)); }
}
async function expectError(sql) {
  try { await db.exec(sql); return false; }
  catch (e) { return true; }
}

// --- setup: production-mirrored roles, grants, RLS (synthetic only) ---
const ver = await db.query("select current_setting('server_version') as v");
console.log('INFO pglite server_version=' + ver.rows[0].v);

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role bypassrls nologin;
  grant usage on schema public to anon, authenticated, service_role;

  create table public.ai_bridge_messages (id uuid primary key default gen_random_uuid(), body text not null);
  create table public.fos_orders (id uuid primary key default gen_random_uuid(), note text not null);
  create table public.fos_settings (id int primary key, value text not null);
  create table public.notes (id uuid primary key default gen_random_uuid(), user_id uuid not null, title text not null);
  create table public.shared_notes (id uuid primary key default gen_random_uuid(), note_id uuid not null, owner_id uuid not null, shared_with uuid not null);

  grant select, insert, update, delete, truncate, references, trigger, maintain
    on public.ai_bridge_messages, public.fos_orders, public.fos_settings
    to anon, authenticated, service_role;
  grant select, insert, update, delete, truncate, references, trigger, maintain
    on public.notes, public.shared_notes
    to authenticated, service_role;

  alter table public.ai_bridge_messages enable row level security;
  alter table public.fos_orders enable row level security;
  alter table public.fos_settings enable row level security;
  alter table public.notes enable row level security;
  alter table public.shared_notes enable row level security;

  create schema if not exists auth;
  create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('arena_test.user_id', true), '')::uuid
    $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create policy notes_own on public.notes for all to authenticated
    using (user_id = auth.uid())
    with check (user_id = auth.uid());

  insert into public.fos_orders (note) values ('seed-order');
  insert into public.fos_settings (id, value) values (1, 'v1');
`);

// Precondition: model really starts from the excessive live-like grants.
check('P0 model starts with live-like excessive grants',
  (await hasPriv('anon', 'fos_orders', 'TRUNCATE')) &&
  (await hasPriv('authenticated', 'notes', 'MAINTAIN')) &&
  (await hasPriv('service_role', 'fos_settings', 'TRUNCATE')));

// --- apply prepared migration atomically ---
let applied = true;
try {
  await db.exec('begin;');
  await db.exec(migration);
  await db.exec('commit;');
} catch (e) {
  applied = false;
  console.log('migration error: ' + String(e && e.message || e));
  try { await db.exec('rollback;'); } catch {}
}
check('P1 migration applies cleanly in one transaction', applied);

// --- privilege assertions required by the batch ---
check('P2 anon lacks TRUNCATE/MAINTAIN/TRIGGER/REFERENCES on sensitive tables',
  await roleLacksAdmin('anon', SENSITIVE));
check('P3 authenticated lacks administrative four on sensitive tables',
  await roleLacksAdmin('authenticated', SENSITIVE));
check('P4 authenticated lacks administrative four on notes/shared_notes',
  await roleLacksAdmin('authenticated', NOTES_TABLES));
check('P5 anon lacks administrative four on notes/shared_notes',
  await roleLacksAdmin('anon', NOTES_TABLES));
check('P6 service_role keeps all eight privileges on sensitive tables',
  await roleKeepsAll('service_role', SENSITIVE));
check('P7 service_role keeps all eight privileges on notes/shared_notes',
  await roleKeepsAll('service_role', NOTES_TABLES));
check('P8 owner postgres keeps all eight privileges on all five tables',
  (await roleKeepsAll('postgres', SENSITIVE)) && (await roleKeepsAll('postgres', NOTES_TABLES)));

// --- functional: TRUNCATE now denied for the stripped roles ---
await db.exec('set role anon');
const anonTruncDenied = await expectDenied('truncate public.fos_orders');
await db.exec('set role none');
check('P9 anon TRUNCATE fos_orders denied at runtime', anonTruncDenied);

await db.exec('set role authenticated');
const authTruncDenied = await expectDenied('truncate public.notes');
await db.exec('set role none');
check('P10 authenticated TRUNCATE notes denied at runtime', authTruncDenied);

check('P11 seed rows intact after denied truncates',
  (await countOf('select count(*)::int as n from public.fos_orders where note = $$seed-order$$')) === 1);

// --- functional: service_role application paths still work ---
let svcOk = true;
try {
  await db.exec('set role service_role');
  await db.exec("insert into public.fos_orders (note) values ('svc')");
  await db.exec("update public.fos_orders set note = 'svc2' where note = 'svc'");
  svcOk = svcOk && (await countOf("select count(*)::int as n from public.fos_orders where note = 'svc2'")) === 1;
  await db.exec("insert into public.ai_bridge_messages (body) values ('bridge-msg')");
  await db.exec("update public.fos_settings set value = 'v2' where id = 1");
  await db.exec("delete from public.fos_orders where note = 'svc2'");
  await db.exec('set role none');
} catch (e) {
  svcOk = false;
  console.log('service_role path error: ' + String(e && e.message || e));
  try { await db.exec('set role none'); } catch {}
}
check('P12 service_role insert/update/select-path/delete works on sensitive tables', svcOk);

// --- functional: authenticated keeps RLS-governed DML on notes ---
let ownOk = false, otherBlocked = false;
try {
  await db.exec('set role authenticated');
  await db.exec(`select set_config('arena_test.user_id', '${USER_A}', false)`);
  await db.exec(`insert into public.notes (user_id, title) values ('${USER_A}', 'own')`);
  ownOk = (await countOf('select count(*)::int as n from public.notes')) === 1;
  otherBlocked = await expectError(`insert into public.notes (user_id, title) values ('${USER_B}', 'other')`);
  await db.exec('set role none');
  await db.query("select set_config('arena_test.user_id', '', false)");
} catch (e) {
  console.log('authenticated notes path error: ' + String(e && e.message || e));
  try { await db.exec('set role none'); } catch {}
}
check('P13 authenticated own-note insert works while other-user insert is RLS-blocked', ownOk && otherBlocked);

// --- idempotence: a second application is a harmless no-op ---
let twice = true;
try {
  await db.exec('begin;');
  await db.exec(migration);
  await db.exec('commit;');
} catch (e) {
  twice = false;
  console.log('second apply error: ' + String(e && e.message || e));
  try { await db.exec('rollback;'); } catch {}
}
check('P14 migration re-applies idempotently and revocations still hold',
  twice && (await roleLacksAdmin('anon', SENSITIVE)) && (await roleLacksAdmin('authenticated', NOTES_TABLES)));

console.log(`\nA1_PRIVILEGES: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
