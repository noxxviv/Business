// A4 isolated-batch local tests (synthetic data only, PGlite).
//
// Mirrors the live SECURITY DEFINER inventory re-read read-only for this
// batch: 13 DEFINER functions in public, all owned by postgres; the six
// create_connection/export_my_data/handle_new_user/mark_messages_read/
// open_sealed_letter/rls_auto_enable carry PUBLIC (ACL OID 0) + anon
// EXECUTE on top of authenticated/service_role; lookup_invite carries
// anon+authenticated+service_role (no PUBLIC) and is intentionally left
// untouched pending a product decision (its email-returning body is
// modeled to document the exposure); can_message/can_see_profile/
// consume_invite/is_connected/note_shared_with_me are already restricted
// to authenticated+service_role; seed_original_letters is service_role
// only; CREATE on schema public is denied to anon/authenticated/
// service_role (USAGE only). Applies the prepared migration in one
// transaction and proves the ACL + functional consequences.
// Embedded-engine limits as in the A1 batch: PGlite here is a local
// PostgreSQL 17.4 engine, not the hosted 17.12 server; trigger firing is
// modeled for handle_new_user, while rls_auto_enable (event trigger) is
// covered by ACL assertions only and needs staging verification before
// any future application. Nothing here touches the live project.
//   npm i --no-save @electric-sql/pglite@0.3.0 && node publish/security-a4-function-privileges.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('./security-a4-function-privileges-migration.sql', import.meta.url), 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name); }
}

const EXCESSIVE = [
  'public.create_connection(text)',
  'public.export_my_data()',
  'public.handle_new_user()',
  'public.mark_messages_read(uuid)',
  'public.open_sealed_letter(uuid)',
  'public.rls_auto_enable()',
];
const RESTRICTED = [
  'public.can_message(uuid)',
  'public.can_see_profile(uuid)',
  'public.consume_invite(text)',
  'public.is_connected(uuid)',
  'public.note_shared_with_me(uuid)',
];
const LOOKUP = 'public.lookup_invite(text)';
const SEED = 'public.seed_original_letters(text)';
const ALL13 = [...EXCESSIVE, LOOKUP, ...RESTRICTED, SEED];
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const db = new PGlite();
async function canExec(role, sig) {
  const r = await db.query('select has_function_privilege($1, $2, $$EXECUTE$$) as v', [role, sig]);
  return r.rows[0].v === true;
}
async function countOf(sql) {
  const r = await db.query(sql);
  return Number(r.rows[0].n);
}
async function expectDenied(sql) {
  try { await db.exec(sql); return false; }
  catch (e) { return /permission denied/i.test(String(e && e.message || e)); }
}
async function aclSnapshot() {
  const r = await db.query(`
    select p.proname, pg_get_function_identity_arguments(p.oid) as args,
           x.grantee::regrole::text as grantee, x.privilege_type as priv
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
    where n.nspname = 'public' and p.prosecdef
      and x.grantee::regrole::text in ('postgres', 'service_role')
    order by p.proname, args, grantee, priv`);
  return JSON.stringify(r.rows);
}

// --- setup: mirrored roles, schema, DEFINER clones, live-like grants ---
const ver = await db.query("select current_setting('server_version') as v");
console.log('INFO embedded server_version=' + ver.rows[0].v + ' (PGlite, not the hosted server)');

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role bypassrls nologin;
  grant usage on schema public to anon, authenticated, service_role;

  create schema if not exists auth;
  create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('arena_test.user_id', true), '')::uuid
    $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create table public.invites (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null, display_name text not null, email text not null,
    token_hash text not null, used_at timestamptz, expires_at timestamptz not null);
  create table public.sealed_letters (id uuid primary key default gen_random_uuid(), body text not null);
  create table public.users (id uuid primary key default gen_random_uuid());
  create table public.audit_log (id uuid primary key default gen_random_uuid(), msg text not null);

  create function public.can_message(peer uuid) returns boolean
    language sql stable security definer set search_path = public
    as $$ select auth.uid() is not null $$;
  create function public.can_see_profile(target uuid) returns boolean
    language sql stable security definer set search_path = public
    as $$ select auth.uid() is not null $$;
  create function public.consume_invite(p_token_hash text) returns boolean
    language plpgsql volatile security definer set search_path = public
    as $$ begin
      if auth.uid() is null then raise exception 'unauthorized'; end if;
      return true;
    end $$;
  create function public.create_connection(code text)
    returns table(peer_id uuid, display_name text, avatar_url text)
    language plpgsql volatile security definer set search_path = public
    as $$ begin
      if auth.uid() is null then raise exception 'unauthorized'; end if;
      return query select gen_random_uuid(), 'Peer'::text, null::text;
    end $$;
  create function public.export_my_data() returns jsonb
    language sql stable security definer set search_path = public
    as $$ select jsonb_build_object('uid', auth.uid()) $$;
  create function public.handle_new_user() returns trigger
    language plpgsql volatile security definer set search_path = public
    as $$ begin
      insert into public.audit_log (msg) values ('new user');
      return new;
    end $$;
  create function public.is_connected(peer uuid) returns boolean
    language sql stable security definer set search_path = public
    as $$ select auth.uid() is not null $$;
  create function public.lookup_invite(p_token_hash text)
    returns table(id uuid, owner_id uuid, display_name text, email text)
    language sql stable security definer set search_path = public
    as $$ select i.id, i.owner_id, i.display_name, i.email
         from public.invites i
         where i.token_hash = p_token_hash and i.used_at is null and i.expires_at > now()
         limit 1 $$;
  create function public.mark_messages_read(peer uuid) returns integer
    language plpgsql volatile security definer set search_path = public
    as $$ begin
      if auth.uid() is null then raise exception 'unauthorized'; end if;
      return 0;
    end $$;
  create function public.note_shared_with_me(p_note uuid) returns boolean
    language sql stable security definer set search_path = public
    as $$ select false $$;
  create function public.open_sealed_letter(p_letter uuid) returns setof public.sealed_letters
    language plpgsql volatile security definer set search_path = public
    as $$ begin
      if auth.uid() is null then raise exception 'unauthorized'; end if;
      return query select * from public.sealed_letters where false;
    end $$;
  create function public.rls_auto_enable() returns event_trigger
    language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
    as $$ begin
      return;
    end $$;
  create function public.seed_original_letters(target_email text) returns text
    language plpgsql volatile security definer set search_path = public, auth
    as $$ begin
      return 'ok';
    end $$;

  create trigger trg_users after insert on public.users
    for each row execute function public.handle_new_user();

  revoke execute on function public.can_message(uuid),
    public.can_see_profile(uuid), public.consume_invite(text),
    public.is_connected(uuid), public.note_shared_with_me(uuid),
    public.lookup_invite(text), public.seed_original_letters(text)
    from public;

  grant execute on function public.create_connection(text), public.export_my_data(),
    public.handle_new_user(), public.mark_messages_read(uuid),
    public.open_sealed_letter(uuid), public.rls_auto_enable()
    to anon, authenticated, service_role;
  grant execute on function public.lookup_invite(text)
    to anon, authenticated, service_role;
  grant execute on function public.can_message(uuid), public.can_see_profile(uuid),
    public.consume_invite(text), public.is_connected(uuid),
    public.note_shared_with_me(uuid)
    to authenticated, service_role;
  grant execute on function public.seed_original_letters(text) to service_role;

  grant insert, select on public.users to authenticated;
  grant select on public.audit_log to authenticated;

  insert into public.invites (owner_id, display_name, email, token_hash, expires_at)
    values ('${USER_A}', 'Owner', 'owner@example.test', 'testhash', now() + interval '1 day');
`);

// Precondition: anon executes exactly the six excessive + lookup_invite.
let anonTrue = 0;
for (const sig of ALL13) if (await canExec('anon', sig)) anonTrue++;
check('P0 model mirrors live: anon executes exactly 7 of 13 DEFINER functions', anonTrue === 7);

const aclBefore = await aclSnapshot();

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

let anonStill = 0;
for (const sig of EXCESSIVE) if (await canExec('anon', sig)) anonStill++;
check('P2 anon effectively EXECUTE-denied on all six excessive functions', anonStill === 0);

let legitKept = true;
for (const sig of EXCESSIVE) {
  if (!(await canExec('authenticated', sig))) legitKept = false;
  if (!(await canExec('service_role', sig))) legitKept = false;
}
check('P3 authenticated and service_role keep EXECUTE on the six functions', legitKept);

check('P4 lookup_invite untouched: anon/authenticated/service_role still execute (decision deferred)',
  (await canExec('anon', LOOKUP)) && (await canExec('authenticated', LOOKUP)) && (await canExec('service_role', LOOKUP)));

let restrictedOk = true;
for (const sig of RESTRICTED) {
  if (await canExec('anon', sig)) restrictedOk = false;
  if (!(await canExec('authenticated', sig))) restrictedOk = false;
  if (!(await canExec('service_role', sig))) restrictedOk = false;
}
if (await canExec('anon', SEED)) restrictedOk = false;
if (await canExec('authenticated', SEED)) restrictedOk = false;
if (!(await canExec('service_role', SEED))) restrictedOk = false;
check('P5 already-restricted functions unchanged (incl. seed service_role-only)', restrictedOk);

const excessiveNames = EXCESSIVE.map(s => s.slice(s.indexOf('.') + 1, s.indexOf('('))).map(n => `'${n}'`).join(', ');
const directLeft = await countOf(`
  select count(*)::int as n from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
  where n.nspname = 'public' and p.prosecdef and p.proname in (${excessiveNames})
    and x.privilege_type = 'EXECUTE'
    and (x.grantee = 0 or x.grantee::regrole::text = 'anon')`);
check('P6 no PUBLIC(0)/anon EXECUTE ACL entries remain on the six functions', directLeft === 0);

const aclAfter = await aclSnapshot();
const sqlOnly = migration.split('\n').filter(l => !l.trim().startsWith('--')).join('\n');
const revokeTargetsProtected = /revoke[^;]*\b(postgres|service_role)\b/i.test(sqlOnly);
check('P7 postgres/service_role direct ACL identical before/after; no REVOKE targets them',
  aclBefore === aclAfter && !revokeTargetsProtected);

await db.exec('set role anon');
const anonDenied = await expectDenied(`select * from public.create_connection('code')`);
await db.exec('set role none');
check('P8 anon RPC call denied at ACL layer (permission denied, not the body guard)', anonDenied);

let authWorks = false, exportUid = '';
try {
  await db.exec('set role authenticated');
  await db.exec(`select set_config('arena_test.user_id', '${USER_A}', false)`);
  const r = await db.query(`select count(*)::int as n from public.create_connection('code')`);
  authWorks = Number(r.rows[0].n) === 1;
  const e = await db.query(`select public.export_my_data() ->> 'uid' as uid`);
  exportUid = String(e.rows[0].uid);
  await db.exec('set role none');
  await db.query("select set_config('arena_test.user_id', '', false)");
} catch (err) {
  console.log('authenticated path error: ' + String(err && err.message || err));
  try { await db.exec('set role none'); } catch {}
}
check('P9 authenticated model-clone create_connection works and export_my_data model returns caller uid (model-limited ACL/behavior, not live-body equivalence)',
  authWorks && exportUid === USER_A);

let triggerFired = false;
try {
  await db.exec('set role authenticated');
  await db.exec('insert into public.users default values');
  await db.exec('set role none');
  triggerFired = (await countOf(`select count(*)::int as n from public.audit_log where msg = 'new user'`)) >= 1;
} catch (err) {
  console.log('trigger path error: ' + String(err && err.message || err));
  try { await db.exec('set role none'); } catch {}
}
check('P10 handle_new_user trigger still fires for authenticated writer after revocation', triggerFired);

let lookupEmail = '';
try {
  await db.exec('set role anon');
  const r = await db.query(`select email from public.lookup_invite('testhash')`);
  lookupEmail = r.rows.length ? String(r.rows[0].email) : '';
  await db.exec('set role none');
} catch (err) {
  console.log('lookup path error: ' + String(err && err.message || err));
  try { await db.exec('set role none'); } catch {}
}
check('P11 lookup_invite exposure documented in model: anon receives email for valid hash (untouched by design)', lookupEmail === 'owner@example.test');

const schemaOk =
  !(await (await db.query(`select has_schema_privilege('anon','public','CREATE') as v`)).rows[0].v) &&
  !(await (await db.query(`select has_schema_privilege('authenticated','public','CREATE') as v`)).rows[0].v) &&
  !(await (await db.query(`select has_schema_privilege('service_role','public','CREATE') as v`)).rows[0].v) &&
  (await (await db.query(`select has_schema_privilege('anon','public','USAGE') as v`)).rows[0].v) &&
  (await (await db.query(`select has_schema_privilege('authenticated','public','USAGE') as v`)).rows[0].v);
check('P12 schema public: CREATE denied to anon/authenticated/service_role, USAGE kept', schemaOk === true);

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
let anonStill2 = 0;
for (const sig of EXCESSIVE) if (await canExec('anon', sig)) anonStill2++;
check('P13 migration re-applies idempotently; anon still denied on the six', twice && anonStill2 === 0);

// Rollback behavior (transactional DDL): re-grant anon EXECUTE first so
// the transaction starts from the pre-migration shape, apply inside the
// transaction (anon denied), roll back, and anon EXECUTE must be restored.
let rolledBack = false;
try {
  await db.exec('grant execute on function public.create_connection(text) to anon');
  await db.exec('begin;');
  await db.exec(migration);
  const deniedInside = !(await canExec('anon', 'public.create_connection(text)'));
  await db.exec('rollback;');
  rolledBack = deniedInside && (await canExec('anon', 'public.create_connection(text)'));
} catch (e) {
  console.log('rollback path error: ' + String(e && e.message || e));
  try { await db.exec('rollback;'); } catch {}
}
check('P14 rollback restores pre-transaction ACL (denied inside tx, anon EXECUTE back after rollback)', rolledBack);

console.log(`\nA4_FUNCTIONS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
