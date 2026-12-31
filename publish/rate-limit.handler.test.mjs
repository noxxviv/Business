// Local handler tests for freelancer-os atomic order+rate-limit RPC.
// Run from repo root:  node publish/rate-limit.handler.test.mjs
// Stubs Deno + fetch, imports the real publish/edge-function.ts, and
// invokes its captured handler with fake requests. No network, no Supabase.

import { createHmac } from 'node:crypto';

const ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  FOS_ADMIN_TOKEN: 'test-admin-token',
  FOS_RATE_HMAC_KEY: 'test-secret-key-for-hmac-0123456789', // 36 bytes
};
let capturedHandler = null;
globalThis.Deno = {
  serve: (h) => { capturedHandler = h; },
  env: { get: (k) => (k in ENV ? ENV[k] : '') },
};

let rpcBehavior = 'created'; // 'created' | 'limited' | '500' | 'throw' | 'garbage'
let rpcCalls = [];

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/rest/v1/rpc/fos_create_order_consume_rate')) {
    rpcCalls.push(JSON.parse(init.body));
    if (rpcBehavior === 'throw') throw new Error('network down');
    if (rpcBehavior === '500') return new Response('db error', { status: 500 });
    if (rpcBehavior === 'garbage') return new Response(JSON.stringify([{ status: 'weird', order_code: null }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (rpcBehavior === 'limited') return new Response(JSON.stringify([{ status: 'limited', order_code: null }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify([{ status: 'created', order_code: 'FOS-TEST01' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/rest/v1/fos_orders')) {
    return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/rest/v1/fos_settings')) {
    return new Response(JSON.stringify([{ value: '' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('nf', { status: 404 });
};

await import('./edge-function.ts');
if (!capturedHandler) { console.error('FAIL: handler not captured'); process.exit(1); }

const hmac = (s, key = ENV.FOS_RATE_HMAC_KEY) => createHmac('sha256', key).update(s).digest('hex');
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}
function reset() { rpcCalls = []; rpcBehavior = 'created'; }
async function postOrder(headers, body = { action: 'order', name: 'Probe Test', email: 'probe.s@degmail.com', plan: 'pro', note: 'test' }) {
  const req = new Request('https://fn.test/functions/v1/freelancer-os', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return capturedHandler(req);
}

// T1 created + payload correctness (fingerprint + all order fields in ONE rpc)
reset();
let res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
let body = await res.json();
check('T1 created -> 200 ok+code', res.status === 200 && body.ok === true && body.code === 'FOS-TEST01', `status=${res.status} body=${JSON.stringify(body)}`);
check('T1 fingerprint is HMAC-SHA256(ip)', rpcCalls[0]?.p_ip_hash === hmac('203.0.113.7'), JSON.stringify(rpcCalls));
check('T1 order fields passed to RPC', rpcCalls[0]?.p_plan === 'pro' && rpcCalls[0]?.p_buyer_name === 'Probe Test' && rpcCalls[0]?.p_buyer_email === 'probe.s@degmail.com' && rpcCalls[0]?.p_note === 'test');

// T2 limited -> 429 generic, no leak
reset(); rpcBehavior = 'limited';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
body = await res.json();
check('T2 limited -> 429', res.status === 429, `status=${res.status}`);
check('T2 response leaks no hash', !JSON.stringify(body).includes(hmac('203.0.113.7')));

// T3 RPC 500 -> fail closed 503
reset(); rpcBehavior = '500';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T3 rpc 500 -> 503 fail-closed', res.status === 503, `status=${res.status}`);

// T4 RPC throws -> 503
reset(); rpcBehavior = 'throw';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T4 rpc throw -> 503 fail-closed', res.status === 503, `status=${res.status}`);

// T5 only spoofable XFF (no cf-connecting-ip) -> 503, RPC never called
reset();
res = await postOrder({ 'x-forwarded-for': '198.51.100.9' });
check('T5 XFF alone untrusted -> 503', res.status === 503 && rpcCalls.length === 0, `status=${res.status} rpc=${rpcCalls.length}`);

// T6 garbage cf value -> 503, RPC not called
reset();
res = await postOrder({ 'cf-connecting-ip': 'not-an-ip' });
check('T6 garbage IP -> 503, no RPC', res.status === 503 && rpcCalls.length === 0);

// T7 IPv6 full form -> /64 bucket
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:db8:abcd:12:5678:9abc:def0:1234' });
check('T7 IPv6 -> /64 fingerprint', rpcCalls[0]?.p_ip_hash === hmac('2001:0db8:abcd:0012::/64'), JSON.stringify(rpcCalls));

// T8 IPv6 compressed -> /64 bucket
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:db8::1' });
check('T8 IPv6 compressed -> /64 fingerprint', rpcCalls[0]?.p_ip_hash === hmac('2001:0db8:0000:0000::/64'), JSON.stringify(rpcCalls));

// T9 missing HMAC secret -> 503 fail-closed
reset();
const savedKey = ENV.FOS_RATE_HMAC_KEY; delete ENV.FOS_RATE_HMAC_KEY;
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
ENV.FOS_RATE_HMAC_KEY = savedKey;
check('T9 missing secret -> 503, no RPC', res.status === 503 && rpcCalls.length === 0);

// T10 invalid email -> 400 BEFORE rate-limit RPC
reset();
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' }, { action: 'order', name: 'Probe Test', email: 'bad-email', plan: 'pro' });
check('T10 invalid fields -> 400 before RPC', res.status === 400 && rpcCalls.length === 0, `status=${res.status}`);

// T11 settings endpoint unaffected
reset();
{
  const req = new Request('https://fn.test/functions/v1/freelancer-os?asset=settings');
  res = await capturedHandler(req);
  const j = await res.json();
  check('T11 settings still works', res.status === 200 && j.payment_url === '');
}

// T12 unexpected RPC payload -> fail closed
reset(); rpcBehavior = 'garbage';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T12 unexpected RPC payload -> 503', res.status === 503, `status=${res.status}`);

// T13 IPv4 leading zeros canonicalized (001.002.003.004 == 1.2.3.4)
reset();
res = await postOrder({ 'cf-connecting-ip': '001.002.003.004' });
const hashPadded = rpcCalls[0]?.p_ip_hash;
check('T13 leading-zero IPv4 -> canonical fingerprint', hashPadded === hmac('1.2.3.4'), JSON.stringify(rpcCalls));
reset();
res = await postOrder({ 'cf-connecting-ip': '1.2.3.4' });
check('T14 equivalent IPv4 spellings share fingerprint', rpcCalls[0]?.p_ip_hash === hashPadded);

// T15 short secret (<32 bytes) -> 503, no RPC
reset();
ENV.FOS_RATE_HMAC_KEY = 'short-secret';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T15 short secret -> 503, no RPC', res.status === 503 && rpcCalls.length === 0, `bytes=${new TextEncoder().encode('short-secret').length}`);

// T16 exactly 31-byte secret -> 503; T17 32-byte secret works
reset();
ENV.FOS_RATE_HMAC_KEY = 'x'.repeat(31);
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T16 31-byte secret -> 503', res.status === 503 && rpcCalls.length === 0);
reset();
ENV.FOS_RATE_HMAC_KEY = 'x'.repeat(32);
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T17 32-byte secret accepted', res.status === 200 && rpcCalls[0]?.p_ip_hash === hmac('203.0.113.7', 'x'.repeat(32)), `status=${res.status}`);
ENV.FOS_RATE_HMAC_KEY = savedKey;

// T18 octet out of range -> 503, no RPC
reset();
res = await postOrder({ 'cf-connecting-ip': '256.1.1.1' });
check('T18 octet>255 -> 503, no RPC', res.status === 503 && rpcCalls.length === 0);


// T19 admin redirect carries no-store (admin page must not be cached)
reset();
res = await capturedHandler(new Request('https://fn.test/functions/v1/freelancer-os?page=admin'));
check('T19 admin redirect -> 302 admin.html + Cache-Control no-store',
  res.status === 302 && (res.headers.get('location') || '').includes('admin.html') &&
  (res.headers.get('cache-control') || '').includes('no-store'), `status=${res.status} cc=${res.headers.get('cache-control')}`);

// T20 JSON responses carry no-store
reset();
res = await capturedHandler(new Request('https://fn.test/functions/v1/freelancer-os?asset=settings'));
check('T20 settings JSON -> Cache-Control no-store',
  res.status === 200 && (res.headers.get('cache-control') || '').includes('no-store'), `cc=${res.headers.get('cache-control')}`);

// T21 upstream DB error body never leaks into the client response
reset();
rpcBehavior = '500';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
const t21text = await res.text();
check('T21 rpc 500 -> generic 503 without upstream detail leak',
  res.status === 503 && !t21text.includes('db error'), `status=${res.status} body=${t21text}`);

// T22 spoofed XFF is ignored when a valid cf-connecting-ip is present
reset();
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '1.1.1.1' });
check('T22 XFF spoof ignored, cf fingerprint used',
  res.status === 200 && rpcCalls[0]?.p_ip_hash === hmac('203.0.113.7'), JSON.stringify(rpcCalls));

// T23 IPv6 equivalent spellings share one /64 fingerprint; other /64 differs
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:0db8:0000:0000:0000:ff00:0042:8329' });
const hA = rpcCalls[0]?.p_ip_hash;
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:db8::ff00:42:8329' });
const hB = rpcCalls[0]?.p_ip_hash;
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:db8:0:0:1::1' });
const hC = rpcCalls[0]?.p_ip_hash;
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:db9::1' });
const hD = rpcCalls[0]?.p_ip_hash;
check('T23 IPv6 spellings + same-/64 hosts share fingerprint', !!hA && hA === hB && hA === hC, JSON.stringify([hA, hB, hC]));
check('T23b different /64 yields different fingerprint', !!hD && hD !== hA);

// T24 malformed IPv6 forms -> 503, RPC never called
reset();
res = await postOrder({ 'cf-connecting-ip': '2001:db8:::1' });
const t24a = res.status === 503 && rpcCalls.length === 0;
reset();
res = await postOrder({ 'cf-connecting-ip': '::ffff:1.2.3.4' });
const t24b = res.status === 503 && rpcCalls.length === 0;
check('T24 malformed IPv6 (triple colon / v4-mapped) -> 503, no RPC', t24a && t24b);


// T25 (F6) correct admin token works (run before failures burn the bucket)
async function postAdmin(token, cfIp) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfIp) headers['cf-connecting-ip'] = cfIp;
  const req = new Request('https://fn.test/functions/v1/freelancer-os', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'admin', op: 'get', token }),
  });
  return capturedHandler(req);
}
reset();
res = await postAdmin(ENV.FOS_ADMIN_TOKEN);
let t25body = {};
try { t25body = await res.json(); } catch (_) {}
check('T25 correct admin token -> 200 ok', res.status === 200 && t25body.ok === true, `status=${res.status}`);

// T26 (F8) per-source limit: source A exhausts its own bucket (401 x5 then
// generic 429) while an independent source B with the CORRECT token is NOT
// locked out. (Replaces the old global-bucket T26, which locked everyone.)
let t26ok = true;
for (let i = 0; i < 5; i++) {
  const r = await postAdmin('wrong-admin-token', '198.51.100.10');
  if (r.status !== 401) t26ok = false;
}
res = await postAdmin('wrong-admin-token', '198.51.100.10');
const t26text = await res.text();
const t26b = await postAdmin(ENV.FOS_ADMIN_TOKEN, '198.51.100.20');
check('T26 source A -> 401 x5 then 429; source B correct token still 200',
  t26ok && res.status === 429 && !t26text.includes('wrong-admin-token') && t26b.status === 200,
  `A=${res.status} B=${t26b.status}`);

// T27 (F8) no trusted source identity (no cf-connecting-ip): NO lockout is
// applied (documented fail-open for availability; global lockout refused).
let t27ok = true;
for (let i = 0; i < 6; i++) {
  const r = await postAdmin('wrong-admin-token');
  if (r.status !== 401) t27ok = false;
}
res = await postAdmin(ENV.FOS_ADMIN_TOKEN);
check('T27 without source identity failures never lock out correct admin',
  t27ok && res.status === 200, `last=${res.status}`);


// U1/U2 (F10) bounded adminFails storage + active-bucket retention.
// Uses a fake clock (Date.now override, restored after) to cross windows.
{
  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  try {
    const S1 = '198.51.100.30';
    let u1pre = true;
    for (let i = 0; i < 4; i++) {
      const r = await postAdmin('wrong-admin-token', S1);
      if (r.status !== 401) u1pre = false;
    }
    // Flood > ADMIN_FAILS_MAX (1024) distinct sources, one failure each.
    let floodOk = true;
    for (let i = 0; i < 1100; i++) {
      const ip = `198.51.${(i >> 8) & 255}.${i & 255}`;
      const r = await postAdmin('wrong-admin-token', ip);
      if (r.status !== 401 && r.status !== 429) floodOk = false; // tracked failure=401, overflow fail-closed=429 (F12)
    }
    const u1fifth = await postAdmin('wrong-admin-token', S1);
    const u1sixth = await postAdmin('wrong-admin-token', S1);
    check('U1 active bucket retained through >cap flood (5th=401, 6th=429)',
      u1pre && floodOk && u1fifth.status === 401 && u1sixth.status === 429,
      `fifth=${u1fifth.status} sixth=${u1sixth.status}`);

    fakeNow += 61000; // cross into a fresh window for S1
    let u2ok = true;
    for (let i = 0; i < 5; i++) {
      const r = await postAdmin('wrong-admin-token', S1);
      if (r.status !== 401) u2ok = false;
    }
    const u2sixth = await postAdmin('wrong-admin-token', S1);
    check('U2 expired window resets counter (no stale lockout, sweep-safe)',
      u2ok && u2sixth.status === 429, `sixth=${u2sixth.status}`);

    // U3 (F11) low-count ACTIVE bucket must never be evicted/reset at cap:
    // SLOW has count=1; after flooding >cap other sources, its next failures
    // continue from 1 (4x401 then 429) instead of restarting from 0.
    const SLOW = '198.51.100.40';
    res = await postAdmin('wrong-admin-token', SLOW);
    let u3flood = res.status === 401;
    for (let i = 0; i < 1100; i++) {
      const ip = `198.51.${(i >> 8) & 255}.${i & 255}`;
      const r = await postAdmin('wrong-admin-token', ip);
      if (r.status !== 401 && r.status !== 429) u3flood = false; // 401 tracked / 429 overflow (F12)
    }
    const u3seq = [];
    for (let i = 0; i < 5; i++) {
      const r = await postAdmin('wrong-admin-token', SLOW);
      u3seq.push(r.status);
    }
    check('U3 low-count active bucket retained at cap (no counter reset)',
      u3flood && u3seq.join(',') === '401,401,401,401,429', u3seq.join(','));

    // X1 (F12) overflow source: wrong token -> generic 429 (never unlimited
    // 401 probing), correct token still authenticates (check not skipped),
    // and the low-count active bucket SLOW above keeps its counter.
    const XFRESH = '198.51.100.50';
    const xWrong = await postAdmin('wrong-admin-token', XFRESH);
    const xRight = await postAdmin(ENV.FOS_ADMIN_TOKEN, XFRESH);
    const slowAfter = await postAdmin('wrong-admin-token', SLOW); // SLOW already at 429 threshold from U3
    check('X1 overflow: failure=429 generic, correct token=200, active bucket intact',
      xWrong.status === 429 && xRight.status === 200 && slowAfter.status === 429,
      `wrong=${xWrong.status} right=${xRight.status} slow=${slowAfter.status}`);
  } finally {
    Date.now = realNow;
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
