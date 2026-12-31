// A1 isolated-batch local tests (synthetic data only, PGlite).
//
// Mirrors the live grant shape proven by read-only catalog SELECTs for this
// batch (owner postgres; anon+authenticated hold all eight table privileges
// on ai_bridge_messages/fos_orders/fos_settings; authenticated holds all
// eight on notes/shared_notes; service_role/postgres hold all eight
// everywhere; no PUBLIC grants; no column-level grants; anon/authenticated
// are members of no role, so effective privileges equal direct ones),
// enables RLS like production, then applies the prepared migration inside
// one transaction and proves, beyond the first review round:
//   - anon/authenticated lose the administrative four EFFECTIVELY
//     (has_table_privilege), not just in the direct ACL,
//   - no direct administrative ACL entries remain for anon/authenticated/
//     PUBLIC (PUBLIC is ACL OID 0, not a pg_roles name), and no
//     column-level grants exist on the five tables,
//   - the direct ACL entries of postgres/service_role are IDENTICAL before
//     and after the migration (snapshot comparison) and no REVOKE statement
//     targets them,
//   - a PUBLIC-grant canary covering all four administrative privileges
//     (including TRIGGER) is stripped by the migration too,
//   - service_role application paths and authenticated RLS DML still work.
// Version-evidence limits (review point 3): run on an EMBEDDED PostgreSQL
// 17.4 engine (PGlite 0.3.0) -- the same major line as the live hosted
// 17.12 server, but NOT a connection to that hosted server, so this run
// does not by itself prove equivalence with it. The live facts used here
// (server_version 17.12 reported by the hosted server itself, and the
// MAINTAIN privilege name accepted by has_table_privilege there) were
// verified read-only against the hosted server instead; no REVOKE has
// been run there.
//   npm i --no-save @electric-sql/pglite@0.3.0   (ships PostgreSQL 17.4)
//   node publish/security-a1-table-privileges.test.mjs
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
const ALL_TABLES = [...SENSITIVE, ...NOTES_TABLES];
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
const TABLES_SQL = ALL_TABLES.map(t => `'${t}'`).join(', ');
async function aclSnapshot(granteeCsv) {
  const r = await db.query(`
    select c.relname as tbl, x.grantee::regrole::text as grantee,
           x.privilege_type as priv, x.is_grantable as grantable
    from pg_class c
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    where c.relkind in ('r','p') and c.relname in (${TABLES_SQL})
      and x.grantee::regrole::text in (${granteeCsv})
    order by tbl, grantee, priv, grantable`);
  return JSON.stringify(r.rows);
}

// --- setup: production-mirrored roles, grants, RLS (synthetic only) ---
const ver = await db.query("select current_setting('server_version') as v");
console.log('INFO embedded server_version=' + ver.rows[0].v + ' (PGlite, not the hosted server)');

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

// ACL snapshot of the untouched roles BEFORE the migration (point 3 fix:
// direct-ACL comparison, not owner has_table_privilege).
const aclBefore = await aclSnapshot("'postgres', 'service_role'");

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

// --- effective-privilege assertions (has_table_privilege = effective) ---
check('P2 anon effectively lacks TRUNCATE/MAINTAIN/TRIGGER/REFERENCES on sensitive tables',
  await roleLacksAdmin('anon', SENSITIVE));
check('P3 authenticated effectively lacks administrative four on sensitive tables',
  await roleLacksAdmin('authenticated', SENSITIVE));
check('P4 authenticated effectively lacks administrative four on notes/shared_notes',
  await roleLacksAdmin('authenticated', NOTES_TABLES));
check('P5 anon effectively lacks administrative four on notes/shared_notes',
  await roleLacksAdmin('anon', NOTES_TABLES));
check('P6 service_role keeps all eight privileges on sensitive tables',
  await roleKeepsAll('service_role', SENSITIVE));
check('P7 service_role keeps all eight privileges on notes/shared_notes',
  await roleKeepsAll('service_role', NOTES_TABLES));

// Point 3 fix: postgres/service_role DIRECT ACL identical before/after,
// and no REVOKE statement in the (non-comment) migration targets them.
const aclAfter = await aclSnapshot("'postgres', 'service_role'");
const sqlOnly = migration.split('\n').filter(l => !l.trim().startsWith('--')).join('\n');
const noTarget = !/revoke[^;]*\b(postgres|service_role)\b/i.test(sqlOnly);
check('P8 direct ACL of postgres/service_role identical before/after and migration targets neither',
  aclBefore === aclAfter && noTarget);

// Point 1 fix (direct side): no administrative ACL entries remain for
// anon/authenticated/PUBLIC anywhere on the five tables. PUBLIC is
// represented in ACLs by OID 0, not by a pg_roles name, so it is matched
// as x.grantee = 0; anon/authenticated are matched by role name.
const directAdminLeft = await countOf(`
  select count(*)::int as n from pg_class c
  cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  where c.relkind in ('r','p') and c.relname in (${TABLES_SQL})
    and x.privilege_type in ('TRUNCATE','MAINTAIN','TRIGGER','REFERENCES')
    and (x.grantee = 0 or x.grantee::regrole::text in ('anon','authenticated'))`);
check('P9 no direct administrative ACL entries remain for anon/authenticated/PUBLIC (grantee=0)', directAdminLeft === 0);

// Point 1 fix (membership side, model mirrors the live pg_auth_members
// evidence): anon/authenticated are members of no role at all.
const memberships = await countOf(`
  select count(*)::int as n from pg_auth_members
  where member in (select oid from pg_roles where rolname in ('anon','authenticated'))`);
check('P10 anon/authenticated hold zero role memberships (no inheritance path)', memberships === 0);

// Point 2 fix: no column-level grants exist on the five tables (mirrors the
// live attacl evidence: zero rows; the migration header carries the
// pre-apply attacl check so future column grants cannot slip through).
const attaclRows = await countOf(`
  select count(*)::int as n from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  where a.attacl is not null and c.relname in (${TABLES_SQL})`);
check('P11 zero column-level grants on the five tables', attaclRows === 0);

// --- functional: TRUNCATE now denied for the stripped roles ---
await db.exec('set role anon');
const anonTruncDenied = await expectDenied('truncate public.fos_orders');
await db.exec('set role none');
check('P12 anon TRUNCATE fos_orders denied at runtime', anonTruncDenied);

await db.exec('set role authenticated');
const authTruncDenied = await expectDenied('truncate public.notes');
await db.exec('set role none');
check('P13 authenticated TRUNCATE notes denied at runtime', authTruncDenied);

check('P14 seed rows intact after denied truncates',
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
check('P15 service_role insert/update/delete works on sensitive tables', svcOk);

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
check('P16 authenticated own-note insert works while other-user insert is RLS-blocked', ownOk && otherBlocked);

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
check('P17 migration re-applies idempotently and revocations still hold',
  twice && (await roleLacksAdmin('anon', SENSITIVE)) && (await roleLacksAdmin('authenticated', NOTES_TABLES)));

// --- PUBLIC canary: privileges granted to PUBLIC must be stripped too ---
// Covers all four administrative privileges, TRIGGER included (review fix).
await db.exec('grant truncate, maintain, trigger, references on public.fos_orders to public');
const viaPublicBefore =
  (await hasPriv('anon', 'fos_orders', 'TRUNCATE')) &&
  (await hasPriv('anon', 'fos_orders', 'TRIGGER')) &&
  (await hasPriv('authenticated', 'fos_orders', 'MAINTAIN'));
let canaryOk = false;
try {
  await db.exec('begin;');
  await db.exec(migration);
  await db.exec('commit;');
  canaryOk = viaPublicBefore &&
    !(await hasPriv('anon', 'fos_orders', 'TRUNCATE')) &&
    !(await hasPriv('anon', 'fos_orders', 'TRIGGER')) &&
    !(await hasPriv('authenticated', 'fos_orders', 'TRIGGER')) &&
    !(await hasPriv('authenticated', 'fos_orders', 'REFERENCES')) &&
    !(await hasPriv('anon', 'fos_orders', 'MAINTAIN'));
} catch (e) {
  console.log('PUBLIC canary error: ' + String(e && e.message || e));
  try { await db.exec('rollback;'); } catch {}
}
check('P18 PUBLIC-granted administrative privileges (TRUNCATE/MAINTAIN/TRIGGER/REFERENCES) are stripped', canaryOk);

// Explicit PUBLIC-row proof (review fix): after the migration applications
// above, no ACL row with grantee = 0 (PUBLIC) carries any administrative
// privilege on any of the five tables — matched by OID, never by name text.
const publicRowsLeft = await countOf(`
  select count(*)::int as n from pg_class c
  cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  where c.relkind in ('r','p') and c.relname in (${TABLES_SQL})
    and x.grantee = 0
    and x.privilege_type in ('TRUNCATE','MAINTAIN','TRIGGER','REFERENCES')`);
check('P19 PUBLIC ACL rows (grantee=0) carry no administrative privileges', publicRowsLeft === 0);

console.log(`\nA1_PRIVILEGES: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
