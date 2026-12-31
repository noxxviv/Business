// Local handler tests for the HARDENED ai-bridge repo copy (not deployed).
// Run from repo root:  node publish/ai-bridge.handler.test.mjs
// Stubs Deno + fetch, imports the real publish/ai-bridge-function.ts.
// Covers: header-only credential (query/body tokens rejected), per-agent
// scoping, transitional legacy fallback, generic errors (no detail leak).

const ENV = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  AI_BRIDGE_TOKEN: 'legacy-secret-token',
  AI_BRIDGE_TOKEN_ARENA: 'arena-secret-token',
  AI_BRIDGE_TOKEN_CHATGPT: 'chatgpt-secret-token',
  OPENAI_API_KEY: '',
};
let capturedHandler = null;
globalThis.Deno = {
  serve: (h) => { capturedHandler = h; },
  env: { get: (k) => (k in ENV ? ENV[k] : '') },
};

let dbMode = 'ok'; // 'ok' | 'insertFail'
let replyRecipient = 'chatgpt';
let replyCompleted = false, storedResult = '', lastPatch = null;
let dbCalls = [];

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  dbCalls.push({ url: u, method: init.method || 'GET' });
  if (u.includes('api.openai.com')) {
    return new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/rest/v1/ai_bridge_messages')) {
    if ((init.method || 'GET') === 'POST') {
      if (dbMode === 'insertFail') return new Response('SECRET-DETAIL-insert', { status: 500 });
      return new Response(JSON.stringify([{ id: 7 }]), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if ((init.method || 'GET') === 'PATCH') {
      lastPatch = { url: u, body: init.body ? JSON.parse(init.body) : null };
      if (!u.includes('status=eq.pending')) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (replyCompleted) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      replyCompleted = true;
      storedResult = lastPatch.body?.result || '';
      return new Response(JSON.stringify([{ id: 7, status: 'done' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('select=to_agent')) {
      return new Response(JSON.stringify([{ to_agent: replyRecipient }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify([{ id: 1, from_agent: 'chatgpt', to_agent: 'arena', message: 'hello' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('nf', { status: 404 });
};

let errorLogs = [];
console.error = (...args) => { errorLogs.push(args.map((a) => { try { return typeof a === 'string' ? a : JSON.stringify(a); } catch { return String(a); } }).join(' ')); };

await import('./ai-bridge-function.ts');
if (!capturedHandler) { console.error('FAIL: handler not captured'); process.exit(1); }

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}
function reset() { dbCalls = []; dbMode = 'ok'; replyRecipient = 'chatgpt'; replyCompleted = false; storedResult = ''; lastPatch = null; errorLogs = []; }
const BASE = 'https://fn.test/functions/v1/ai-bridge';
async function call(path, { headers = {}, body } = {}) {
  const req = new Request(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return capturedHandler(req);
}
const ARENA = { 'x-bridge-token': 'arena-secret-token' };
const CHATGPT = { 'authorization': 'Bearer chatgpt-secret-token' };
const LEGACY = { 'x-bridge-token': 'legacy-secret-token' };

// B1 header per-agent token: send as arena works; send claiming chatgpt with arena token fails
reset();
let res = await call('?op=send', { headers: ARENA, body: { from_agent: 'arena', to_agent: 'chatgpt', message: 'hi' } });
check('B1 arena header token sends as arena', res.status === 200, `status=${res.status}`);
reset();
res = await call('?op=send', { headers: ARENA, body: { from_agent: 'chatgpt', to_agent: 'arena', message: 'hi' } });
check('B1b arena token cannot send as chatgpt (scope)', res.status === 401 && dbCalls.length === 0, `status=${res.status}`);

// B2 query-string token rejected even when correct
reset();
res = await call('?op=poll&agent=arena&token=arena-secret-token');
check('B2 query token rejected', res.status === 401 && dbCalls.length === 0, `status=${res.status}`);

// B3 body token rejected even when correct
reset();
res = await call('?op=send', { body: { from_agent: 'arena', to_agent: 'chatgpt', message: 'hi', token: 'arena-secret-token' } });
check('B3 body token rejected', res.status === 401 && dbCalls.length === 0, `status=${res.status}`);

// B4 wrong-scope poll: arena token cannot poll chatgpt inbox; own inbox ok; bearer header works
reset();
res = await call('?op=poll&agent=chatgpt', { headers: ARENA });
check('B4 arena token cannot poll chatgpt inbox', res.status === 401, `status=${res.status}`);
reset();
res = await call('?op=poll&agent=arena', { headers: ARENA });
const b4body = await res.json().catch(() => ({}));
check('B4b arena polls own inbox via header', res.status === 200 && Array.isArray(b4body.messages), `status=${res.status}`);
check('B4c poll JSON carries Cache-Control no-store', (res.headers.get('cache-control') || '').includes('no-store'));

// B5 (F2) legacy: DISABLED by default; accepted only with explicit flag=1
reset();
res = await call('?op=send', { headers: LEGACY, body: { from_agent: 'chatgpt', to_agent: 'arena', message: 'hi' } });
check('B5 legacy token rejected by default (flag closed)', res.status === 401 && dbCalls.length === 0, `status=${res.status}`);
ENV.AI_BRIDGE_ALLOW_LEGACY_TOKEN = '1';
reset();
res = await call('?op=send', { headers: LEGACY, body: { from_agent: 'chatgpt', to_agent: 'arena', message: 'hi' } });
check('B5b legacy accepted only when explicitly enabled', res.status === 200, `status=${res.status}`);
delete ENV.AI_BRIDGE_ALLOW_LEGACY_TOKEN;

// B5c reverse scoping: chatgpt token cannot poll arena inbox or send as arena
reset();
res = await call('?op=poll&agent=arena', { headers: CHATGPT });
check('B5c chatgpt token cannot poll arena inbox', res.status === 401, `status=${res.status}`);
reset();
res = await call('?op=send', { headers: CHATGPT, body: { from_agent: 'arena', to_agent: 'chatgpt', message: 'hi' } });
check('B5d chatgpt token cannot send as arena', res.status === 401 && dbCalls.length === 0, `status=${res.status}`);

// B6 no credential at all -> 401, DB untouched
reset();
res = await call('?op=poll&agent=arena');
check('B6 missing credential -> 401, no DB call', res.status === 401 && dbCalls.length === 0);

// B7 reply scoping: recipient=chatgpt; arena token rejected, chatgpt bearer ok
reset(); replyRecipient = 'chatgpt';
res = await call('?op=reply', { headers: ARENA, body: { id: 7, result: 'done' } });
check('B7 non-recipient cannot reply', res.status === 401, `status=${res.status}`);
reset(); replyRecipient = 'chatgpt';
res = await call('?op=reply', { headers: CHATGPT, body: { id: 7, result: 'done' } });
check('B7b recipient agent can reply', res.status === 200, `status=${res.status}`);

// B8 DB insert failure -> generic error, upstream detail NOT leaked
reset(); dbMode = 'insertFail';
res = await call('?op=send', { headers: ARENA, body: { from_agent: 'arena', to_agent: 'chatgpt', message: 'hi' } });
const b8text = await res.text();
check('B8 insert failure generic, no detail leak', res.status === 500 && !b8text.includes('SECRET-DETAIL'), `status=${res.status} body=${b8text}`);
check('B8b SECRET-DETAIL absent from captured server logs', !errorLogs.join('\n').includes('SECRET-DETAIL'), errorLogs.join('|'));

// B9 ask without OPENAI_API_KEY -> 503 (authenticated arena), no DB write
reset();
res = await call('?op=ask', { headers: ARENA, body: { prompt: 'hi' } });
check('B9 ask unconfigured -> 503', res.status === 503, `status=${res.status}`);

// B10 public endpoints remain public and generic
reset();
res = await call('?op=selftest');
check('B10 selftest public', res.status === 200, `status=${res.status}`);


// C1 (F3) OpenAPI security scheme: protected ops only, no token params/bodies
reset();
res = await call('?op=openapi');
const spec = await res.json();
const scheme = spec.components?.securitySchemes?.bridgeToken;
check('C1 OpenAPI bridgeToken apiKey-header scheme',
  scheme?.type === 'apiKey' && scheme?.in === 'header' && scheme?.name === 'x-bridge-token', JSON.stringify(scheme));
const protOps = [spec.paths?.['/send']?.post, spec.paths?.['/poll']?.get, spec.paths?.['/reply']?.post, spec.paths?.['/ask']?.post];
check('C1b all protected ops carry security requirement',
  protOps.every((o) => JSON.stringify(o?.security) === '[{"bridgeToken":[]}]'), JSON.stringify(protOps.map((o) => o?.security)));
check('C1c no "token" property anywhere in paths', !/"token"\s*:/.test(JSON.stringify(spec.paths)));
check('C1d poll parameters contain only agent',
  (spec.paths?.['/poll']?.get?.parameters || []).map((p) => p.name).join(',') === 'agent');
check('C1e from_agent enum excludes user (runtime-validated set)',
  !(spec.paths?.['/send']?.post?.requestBody?.content?.['application/json']?.schema?.properties?.from_agent?.enum || []).includes('user'));

// C2 (F4) runtime agent validation -> 400, DB never called
reset();
res = await call('?op=send', { headers: ARENA, body: { from_agent: 'eve', to_agent: 'chatgpt', message: 'hi' } });
check('C2 invalid from_agent -> 400, no DB call', res.status === 400 && dbCalls.length === 0, `status=${res.status}`);
reset();
res = await call('?op=send', { headers: ARENA, body: { from_agent: 'arena', to_agent: 'eve', message: 'hi' } });
check('C2b invalid to_agent -> 400, no DB call', res.status === 400 && dbCalls.length === 0, `status=${res.status}`);
reset();
res = await call('?op=poll&agent=eve', { headers: ARENA });
check('C2c invalid poll agent -> 400, no DB call', res.status === 400 && dbCalls.length === 0, `status=${res.status}`);
reset();
res = await call('?op=poll', { headers: ARENA });
check('C2d missing poll agent -> 400, no DB call', res.status === 400 && dbCalls.length === 0, `status=${res.status}`);

// C3 (F5) reply replay: second reply -> 409, first result preserved
reset(); replyRecipient = 'chatgpt';
res = await call('?op=reply', { headers: CHATGPT, body: { id: 7, result: 'first' } });
const c3first = res.status;
res = await call('?op=reply', { headers: CHATGPT, body: { id: 7, result: 'second' } });
check('C3 replay -> 409 and first result preserved',
  c3first === 200 && res.status === 409 && storedResult === 'first', `first=${c3first} second=${res.status} stored=${storedResult}`);
check('C3b PATCH filter requires pending + recipient',
  (lastPatch?.url || '').includes('status=eq.pending') && (lastPatch?.url || '').includes('to_agent=eq.chatgpt'), lastPatch?.url);


// E1/E2 (F7) reply pre-auth lookup guard + no existence oracle.
// NOTE: E2 runs before E1 because E1 deliberately exhausts the shared
// in-isolate prelookup bucket (10 failures/60s).
reset(); replyRecipient = 'chatgpt';
res = await call('?op=reply', { headers: ARENA, body: { id: 7, result: 'x' } });
const e2a = { s: res.status, b: await res.text() };
reset(); replyRecipient = '';
res = await call('?op=reply', { headers: ARENA, body: { id: 999, result: 'x' } });
const e2b = { s: res.status, b: await res.text() };
check('E2 unknown id vs unauthorized reply indistinguishable (same 401 body)',
  e2a.s === 401 && e2b.s === 401 && e2a.b === e2b.b, JSON.stringify([e2a, e2b]));

reset(); replyRecipient = 'chatgpt';
const replyLookups = () => dbCalls.filter((c) => c.url.includes('select=to_agent')).length;
let e1saw429 = false, e1before = true;
for (let i = 0; i < 14; i++) {
  res = await call('?op=reply', { headers: ARENA, body: { id: 7, result: 'x' } });
  if (res.status === 429) { e1saw429 = true; break; }
  if (res.status !== 401) e1before = false;
}
const e1lookupsBefore = replyLookups();
res = await call('?op=reply', { headers: ARENA, body: { id: 7, result: 'x' } });
check('E1 pre-auth reply lookups capped; 429 stops DB lookup itself',
  e1saw429 && e1before && res.status === 429 && replyLookups() === e1lookupsBefore,
  `saw429=${e1saw429} lookups=${replyLookups()}`);

// G1 (F9) per-source reply budget: source A exhausts its own prelookup
// bucket (429, lookup stops) while independent source B can still reply.
reset(); replyRecipient = 'chatgpt';
const SRC_A = { 'x-bridge-token': 'wrong-token', 'cf-connecting-ip': '203.0.113.10' };
let g429 = false;
for (let i = 0; i < 14; i++) {
  res = await call('?op=reply', { headers: SRC_A, body: { id: 7, result: 'x' } });
  if (res.status === 429) { g429 = true; break; }
}
const gLookups = replyLookups();
res = await call('?op=reply', { headers: SRC_A, body: { id: 7, result: 'x' } });
const gAStopped = res.status === 429 && replyLookups() === gLookups;
res = await call('?op=reply', { headers: { ...CHATGPT, 'cf-connecting-ip': '203.0.113.20' }, body: { id: 7, result: 'from-b' } });
check('G1 source A exhausted+lookup stopped; independent source B reply succeeds',
  g429 && gAStopped && res.status === 200 && storedResult === 'from-b',
  `g429=${g429} stopped=${gAStopped} B=${res.status} stored=${storedResult}`);

// D1 (F6) auth-failure limiter per (op, scope): 10 failures/60s -> 429
// (send/arena scope chosen so the ask cost test below starts clean)
reset();
let saw429 = false, all401before = true;
for (let i = 0; i < 12; i++) {
  res = await call('?op=send', { headers: { 'x-bridge-token': 'wrong-token' }, body: { from_agent: 'arena', to_agent: 'chatgpt', message: 'x' } });
  if (res.status === 429) { saw429 = true; break; }
  if (res.status !== 401) all401before = false;
}
check('D1 repeated auth failures -> 401s then generic 429', saw429 && all401before, `saw429=${saw429}`);

// D2 (F6) /ask cost limiter per authenticated agent: 20/60s -> 429
ENV.OPENAI_API_KEY = 'test-openai-key';
reset();
let askOk = 0, askLast = 0;
for (let i = 0; i < 21; i++) {
  res = await call('?op=ask', { headers: CHATGPT, body: { prompt: 'hi' } });
  askLast = res.status;
  if (res.status === 200) askOk++;
}
check('D2 ask limited to 20/min per agent then 429', askOk === 20 && askLast === 429, `ok=${askOk} last=${askLast}`);
ENV.OPENAI_API_KEY = '';

// V1 placed after D2: its flood intentionally saturates the bucket map
// (overflow-untracked policy), which would otherwise starve earlier tests.
// V1 (F11) low-count reply source bucket is never evicted/reset at cap:
// IP_L has 1 failure; after flooding the bucket map with other sources its
// counter continues from 1 (9x401 then 429) instead of restarting.
reset(); replyRecipient = 'chatgpt';
const IP_L = '203.0.113.99';
const wrongFrom = (ip) => call('?op=reply', { headers: { 'x-bridge-token': 'wrong-token', 'cf-connecting-ip': ip }, body: { id: 7, result: 'x' } });
res = await wrongFrom(IP_L);
let v1flood = res.status === 401;
for (let i = 0; i < 700; i++) {
  const ip = `203.0.${(i >> 8) & 255}.${i & 255}`;
  const r = await wrongFrom(ip);
  if (r.status !== 401 && r.status !== 429) v1flood = false; // 401 tracked / 429 overflow fail-closed (F12)
}
const v1seq = [];
for (let i = 0; i < 10; i++) {
  const r = await wrongFrom(IP_L);
  v1seq.push(r.status);
}
check('V1 low-count reply bucket retained at cap (no counter reset)',
  v1flood && v1seq.join(',') === '401,401,401,401,401,401,401,401,401,429', v1seq.join(','));


// W1 (F12) overflow source rejected BEFORE DB lookup: map is saturated by
// V1's flood, so a brand-new source (even with a correct token) gets 429
// fail-closed and no select=to_agent lookup is issued for it.
reset(); replyRecipient = 'chatgpt';
const wLookups = () => dbCalls.filter((c) => c.url.includes('select=to_agent')).length;
const wBefore = wLookups();
res = await call('?op=reply', { headers: { ...CHATGPT, 'cf-connecting-ip': '203.0.113.200' }, body: { id: 7, result: 'x' } });
check('W1 overflow reply source -> 429 before DB lookup (no lookup issued)',
  res.status === 429 && wLookups() === wBefore, `status=${res.status} lookups=${wLookups()}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
