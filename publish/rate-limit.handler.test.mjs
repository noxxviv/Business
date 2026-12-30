// Local handler tests for freelancer-os rate limiting.
// Run from repo root:  node publish/rate-limit.handler.test.mjs
// Stubs Deno + fetch, imports the real publish/edge-function.ts, and
// invokes its captured handler with fake requests. No network, no Supabase.

import { createHmac } from 'node:crypto';

const ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  FOS_ADMIN_TOKEN: 'test-admin-token',
  FOS_RATE_HMAC_KEY: 'test-secret-key-for-hmac',
};
let capturedHandler = null;
globalThis.Deno = {
  serve: (h) => { capturedHandler = h; },
  env: { get: (k) => (k in ENV ? ENV[k] : '') },
};

let rpcBehavior = 'true'; // 'true' | 'false' | '500' | 'throw' | 'garbage'
let rpcCalls = [];
let ordersInserted = 0;

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/rest/v1/rpc/fos_rate_limit_consume')) {
    rpcCalls.push(JSON.parse(init.body));
    if (rpcBehavior === 'throw') throw new Error('network down');
    if (rpcBehavior === '500') return new Response('db error', { status: 500 });
    if (rpcBehavior === 'false') return new Response('false', { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (rpcBehavior === 'garbage') return new Response('"unexpected"', { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('true', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/rest/v1/fos_orders') && init.method === 'POST') {
    ordersInserted++;
    return new Response(JSON.stringify([{ order_code: 'FOS-TEST01' }]), { status: 201, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/rest/v1/fos_settings')) {
    return new Response(JSON.stringify([{ value: '' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('nf', { status: 404 });
};

await import('./edge-function.ts');
if (!capturedHandler) { console.error('FAIL: handler not captured'); process.exit(1); }

const hmac = (s) => createHmac('sha256', ENV.FOS_RATE_HMAC_KEY).update(s).digest('hex');
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}
function reset() { rpcCalls = []; ordersInserted = 0; rpcBehavior = 'true'; }
async function postOrder(headers) {
  const req = new Request('https://fn.test/functions/v1/freelancer-os', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ action: 'order', name: 'Probe Test', email: 'probe.s@degmail.com', plan: 'pro', note: 'test' }),
  });
  return capturedHandler(req);
}

// T1 happy path + HMAC correctness
reset();
let res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
let body = await res.json();
check('T1 allowed -> 200 ok', res.status === 200 && body.ok === true, `status=${res.status}`);
check('T1 order inserted once', ordersInserted === 1);
check('T1 fingerprint is HMAC-SHA256(ip)', rpcCalls[0]?.p_ip_hash === hmac('203.0.113.7'), JSON.stringify(rpcCalls));

// T2 limited -> 429, no insert, no leak
reset(); rpcBehavior = 'false';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
body = await res.json();
check('T2 limited -> 429', res.status === 429, `status=${res.status}`);
check('T2 no order created', ordersInserted === 0);
check('T2 response leaks no hash/count', !JSON.stringify(body).includes(hmac('203.0.113.7')));

// T3 RPC 500 -> fail closed 503
reset(); rpcBehavior = '500';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T3 rpc 500 -> 503 fail-closed', res.status === 503 && ordersInserted === 0, `status=${res.status}`);

// T4 RPC throws -> 503
reset(); rpcBehavior = 'throw';
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
check('T4 rpc throw -> 503 fail-closed', res.status === 503 && ordersInserted === 0, `status=${res.status}`);

// T5 only spoofable XFF (no cf-connecting-ip) -> 503, RPC never called
reset();
res = await postOrder({ 'x-forwarded-for': '198.51.100.9' });
check('T5 XFF alone untrusted -> 503', res.status === 503 && ordersInserted === 0 && rpcCalls.length === 0, `status=${res.status} rpc=${rpcCalls.length}`);

// T6 garbage cf value -> 503, RPC not called
reset();
res = await postOrder({ 'cf-connecting-ip': 'not-an-ip' });
check('T6 garbage IP -> 503, no RPC', res.status === 503 && rpcCalls.length === 0 && ordersInserted === 0);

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
const saved = ENV.FOS_RATE_HMAC_KEY; delete ENV.FOS_RATE_HMAC_KEY;
res = await postOrder({ 'cf-connecting-ip': '203.0.113.7' });
ENV.FOS_RATE_HMAC_KEY = saved;
check('T9 missing secret -> 503, no RPC', res.status === 503 && rpcCalls.length === 0 && ordersInserted === 0);

// T10 invalid email -> 400 BEFORE rate-limit RPC
reset();
{
  const req = new Request('https://fn.test/functions/v1/freelancer-os', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
    body: JSON.stringify({ action: 'order', name: 'Probe Test', email: 'bad-email', plan: 'pro' }),
  });
  res = await capturedHandler(req);
  check('T10 invalid fields -> 400 before RPC', res.status === 400 && rpcCalls.length === 0 && ordersInserted === 0, `status=${res.status}`);
}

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
check('T12 unexpected RPC payload -> 503', res.status === 503 && ordersInserted === 0, `status=${res.status}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
