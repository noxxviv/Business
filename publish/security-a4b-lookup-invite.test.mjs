// A4b synthetic tests for lookup_invite minimization (PGlite, fake data).
//
// Models (a) the CURRENT live lookup_invite body verbatim (email exposed
// pre-authentication -- the documented finding) and (b) the proposed
// lookup_invite_public from security-a4b-lookup-invite-proposal.sql
// (display_name + expiry only). Proves: valid/expired/used/unknown/MALFORMED
// token behavior for both, that the proposed function returns no email or
// internal ids in its result columns, and that its ACL matches the proposal.
// All tokens/emails here are synthetic. Embedded PostgreSQL 17.4 via
// PGlite 0.3.0 -- a local model, not the hosted server; nothing live is
// touched.
//   npm i --no-save @electric-sql/pglite@0.3.0 && node publish/security-a4b-lookup-invite.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const proposal = readFileSync(new URL('./security-a4b-lookup-invite-proposal.sql', import.meta.url), 'utf8');

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS ' + name); }
  else { failed++; console.log('FAIL ' + name); }
}

const db = new PGlite();
const ver = await db.query("select current_setting('server_version') as v");
console.log('INFO embedded server_version=' + ver.rows[0].v + ' (PGlite, not the hosted server)');

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role bypassrls nologin;
  grant usage on schema public to anon, authenticated, service_role;

  create table public.invites (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null, display_name text not null, email text not null,
    token_hash text not null, used_at timestamptz, expires_at timestamptz not null);

  -- current live body, mirrored (returns email pre-authentication)
  create function public.lookup_invite(p_token_hash text)
    returns table(id uuid, owner_id uuid, display_name text, email text)
    language sql stable security definer set search_path = public
    as $$ select i.id, i.owner_id, i.display_name, i.email
         from public.invites i
         where i.token_hash = p_token_hash and i.used_at is null and i.expires_at > now()
         limit 1 $$;

  revoke execute on function public.lookup_invite(text) from public;
  grant execute on function public.lookup_invite(text) to anon, authenticated, service_role;

  insert into public.invites (owner_id, display_name, email, token_hash, used_at, expires_at) values
    ('11111111-1111-4111-8111-111111111111', 'Ilyas Owner', 'owner@example.test', 'validhash', null, now() + interval '1 day'),
    ('22222222-2222-4222-8222-222222222222', 'Expired Owner', 'expired@example.test', 'expiredhash', null, now() - interval '1 day'),
    ('33333333-3333-4333-8333-333333333333', 'Used Owner', 'used@example.test', 'usedhash', now(), now() + interval '1 day');
`);

// Apply the proposal exactly as written (additive function + ACL).
let applied = true;
try {
  await db.exec('begin;');
  await db.exec(proposal);
  await db.exec('commit;');
} catch (e) {
  applied = false;
  console.log('proposal error: ' + String(e && e.message || e));
  try { await db.exec('rollback;'); } catch {}
}
check('Q1 proposal applies cleanly in one transaction', applied);

async function callAs(role, sql) {
  await db.exec(`set role ${role}`);
  try { return await db.query(sql); }
  finally { await db.exec('set role none'); }
}

// Current behavior (documented exposure, unchanged by design here).
const cur = await callAs('anon', `select * from public.lookup_invite('validhash')`);
check('Q2 current: anon with valid hash receives email + owner_id (exposure documented)',
  cur.rows.length === 1 && cur.rows[0].email === 'owner@example.test' && !!cur.rows[0].owner_id);

const curStates = [
  (await callAs('anon', `select * from public.lookup_invite('expiredhash')`)).rows.length,
  (await callAs('anon', `select * from public.lookup_invite('usedhash')`)).rows.length,
  (await callAs('anon', `select * from public.lookup_invite('no-such-hash')`)).rows.length,
];
check('Q3 current: expired/used/unknown hashes return zero rows', curStates.every(n => n === 0));

// Proposed behavior: minimized columns.
const prop = await callAs('anon', `select * from public.lookup_invite_public('validhash')`);
const cols = (prop.fields || []).map(f => f.name).sort().join(',');
check('Q4 proposed: anon with valid hash gets display_name+expires_at only (no email/owner_id columns)',
  prop.rows.length === 1 && prop.rows[0].display_name === 'Ilyas Owner' && cols === 'display_name,expires_at');

const propStates = [
  (await callAs('anon', `select * from public.lookup_invite_public('expiredhash')`)).rows.length,
  (await callAs('anon', `select * from public.lookup_invite_public('usedhash')`)).rows.length,
  (await callAs('anon', `select * from public.lookup_invite_public('no-such-hash')`)).rows.length,
  (await callAs('anon', `select * from public.lookup_invite_public('')`)).rows.length,
  (await callAs('anon', `select * from public.lookup_invite_public('%!@#$')`)).rows.length,
];
check('Q5 proposed: expired/used/unknown/empty/malformed tokens uniformly return zero rows',
  propStates.every(n => n === 0));

// Repeated wrong attempts: still uniformly empty (no oracle difference in
// row presence; throttling itself remains a caller-side requirement).
let allEmpty = true;
for (let i = 0; i < 5; i++) {
  const r = await callAs('anon', `select * from public.lookup_invite_public('guess-${i}')`);
  if (r.rows.length !== 0) allEmpty = false;
}
check('Q6 proposed: repeated unknown-token attempts remain uniformly empty', allEmpty);

async function canExec(role, sig) {
  const r = await db.query('select has_function_privilege($1, $2, $$EXECUTE$$) as v', [role, sig]);
  return r.rows[0].v === true;
}
check('Q7 proposed ACL: anon+authenticated+service_role execute, PUBLIC has no direct entry',
  (await canExec('anon', 'public.lookup_invite_public(text)')) &&
  (await canExec('authenticated', 'public.lookup_invite_public(text)')) &&
  (await canExec('service_role', 'public.lookup_invite_public(text)')) &&
  (await db.query(`select count(*)::int as n from pg_proc p
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
      where p.proname = 'lookup_invite_public' and x.grantee = 0`)).rows[0].n === 0);

console.log(`\nA4B_LOOKUP_INVITE: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
