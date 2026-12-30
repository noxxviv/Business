// SQL tests for publish/rate-limit-migration.sql (atomic order+rate RPC).
// Run from a normal repo checkout:
//   npm i --no-save @electric-sql/pglite   # at repo root (node_modules is gitignored)
//   node publish/rate-limit.sql.test.mjs
// The migration path resolves relative to this file (import.meta.url);
// RL_MIGRATION env var can override it. Uses a local mirror of fos_orders
// (buyer_email NOT NULL to force failures).

import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATION = process.env.RL_MIGRATION || fileURLToPath(new URL('./rate-limit-migration.sql', import.meta.url));
const db = new PGlite();
for (const r of ['anon', 'authenticated', 'service_role']) {
  try { await db.exec(`create role ${r} nologin;`); } catch (e) { /* exists */ }
}
// Mirror of production fos_orders columns (test-only NOT NULL on buyer_email
// lets us force insert failures to prove quota rollback).
await db.exec(`
  create table public.fos_orders (
    id bigint generated always as identity primary key,
    order_code text unique,
    plan text,
    buyer_name text,
    buyer_email text not null,
    note text,
    status text not null default 'new',
    created_at timestamptz not null default now()
  );`);
await db.exec(readFileSync(MIGRATION, 'utf8'));

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${extra}`); } };
const create = async (h, email = 'a@b.co') =>
  (await db.query(
    'select status, order_code from public.fos_create_order_consume_rate($1,$2,$3,$4,$5)',
    [h, 'pro', 'Test User', email, 'note'])).rows[0];
const orders = async (h_note = null) => Number((await db.query('select count(*)::int c from public.fos_orders')).rows[0].c);
const rateCount = async (h) => Number((await db.query('select count(*)::int c from public.fos_rate_log where ip_hash=$1', [h])).rows[0].c);

const h1 = 'a'.repeat(64), h3 = 'c'.repeat(64), h4 = 'd'.repeat(64), h5 = 'e'.repeat(64), h6 = '6'.repeat(64);

// S1 sequential: 5 created (valid unique codes), then limited; rows consistent
const results = [];
for (let i = 0; i < 7; i++) results.push(await create(h1, `u${i}@b.co`));
const statuses = results.map(r => r.status);
const codes = results.filter(r => r.status === 'created').map(r => r.order_code);
check('S1 five created then limited', JSON.stringify(statuses) === JSON.stringify(['created','created','created','created','created','limited','limited']), JSON.stringify(statuses));
check('S1 codes well-formed+unique', codes.every(c => /^FOS-[0-9A-Z]{6}$/.test(c)) && new Set(codes).size === 5, JSON.stringify(codes));
check('S1 orders==5 and rate==5', (await orders()) === 5 && (await rateCount(h1)) === 5);
check('S1 created rows have status new', Number((await db.query("select count(*)::int c from public.fos_orders where status='new'")).rows[0].c) === 5);

// S2 daily window independent of 1h: 20 rate rows 2h ago -> limited, no new order
for (let i = 0; i < 20; i++) await db.query("insert into public.fos_rate_log(ip_hash, created_at) values ($1, now() - interval '2 hours')", [h3]);
const before2 = await orders();
const r3 = await create(h3);
check('S2 24h limit rejects (empty 1h bucket)', r3.status === 'limited' && (await orders()) === before2 && (await rateCount(h3)) === 20);

// S3 sliding window: 5 rate rows 61min ago -> created allowed
for (let i = 0; i < 5; i++) await db.query("insert into public.fos_rate_log(ip_hash, created_at) values ($1, now() - interval '61 minutes')", [h4]);
const r4 = await create(h4);
check('S3 sliding window allows after 1h', r4.status === 'created', JSON.stringify(r4));

// S4 INSERT FAILURE -> whole transaction rolls back (quota NOT consumed)
const rateBefore = await rateCount(h6);
const ordersBefore = await orders();
let threw = false;
try { await create(h6, null); } catch (e) { threw = true; }
check('S4 failing insert raises', threw === true);
check('S4 quota not consumed on failure', (await rateCount(h6)) === rateBefore && (await orders()) === ordersBefore);
const r6 = await create(h6, 'ok@b.co');
check('S4 valid create after failure succeeds', r6.status === 'created' && (await rateCount(h6)) === rateBefore + 1);

// S5 cleanup >48h on next call
await db.query("insert into public.fos_rate_log(ip_hash, created_at) values ($1, now() - interval '49 hours')", [h5]);
await create('9'.repeat(64));
const oldRows = Number((await db.query("select count(*)::int c from public.fos_rate_log where created_at < now() - interval '48 hours'")).rows[0].c);
check('S5 expired rows cleaned', oldRows === 0, `old=${oldRows}`);

// S6 malformed hash -> limited, nothing recorded
const o6 = await orders();
const rBad = await create('short');
check('S6 malformed hash -> limited, no rows', rBad.status === 'limited' && (await orders()) === o6 && (await rateCount('short')) === 0);

// S7 cleanup function directly: deletes >48h only, returns deleted count
const h7 = '7'.repeat(64);
for (let i = 0; i < 2; i++) await db.query("insert into public.fos_rate_log(ip_hash, created_at) values ($1, now() - interval '49 hours')", [h7]);
await db.query("insert into public.fos_rate_log(ip_hash, created_at) values ($1, now() - interval '47 hours')", [h7]);
await db.query("insert into public.fos_rate_log(ip_hash, created_at) values ($1, now() - interval '10 minutes')", [h7]);
const deleted = Number((await db.query('select public.fos_rate_log_cleanup() as d')).rows[0].d);
check('S7 cleanup() deletes only >48h, returns 2', deleted === 2, `deleted=${deleted}`);
check('S7 cleanup keeps <=48h rows', (await rateCount(h7)) === 2, `remaining=${await rateCount(h7)}`);

// S8 retention arithmetic proof: worst-case age at deletion over all
// creation phases (row created at offset phi after a cleanup run;
// deleted at the first run where age > threshold). The old pairing
// (daily run, 72h threshold) must breach 72h; the new pairing
// (hourly run, 48h threshold) must stay <= 72h when hourly runs
// execute on schedule (scheduler outages are an ops gate, not math).
function worstCaseRetention(intervalH, thresholdH) {
  let worst = 0;
  for (let phi = 0; phi < intervalH * 3600; phi += 30) {
    let age = phi / 3600;
    while (age <= thresholdH) age += intervalH;
    if (age > worst) worst = age;
  }
  return worst;
}
const oldWorst = worstCaseRetention(24, 72);
const newWorst = worstCaseRetention(1, 48);
check('S8 old daily+72h breaches 72h (regression guard)', oldWorst > 72, `oldWorst=${oldWorst}`);
check('S8 new hourly+48h bounds retention <=72h', newWorst <= 72, `newWorst=${newWorst}`);
console.log(`   retention worst-case: old=${oldWorst.toFixed(2)}h new=${newWorst.toFixed(2)}h`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
