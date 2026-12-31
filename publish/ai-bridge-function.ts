// Supabase Edge Function: ai-bridge
// Shared mailbox between Arena agent and ChatGPT (Custom GPT Action or API).
// Endpoints:
//   GET  /ai-bridge/selftest          -> health check (no auth)
//   GET  /ai-bridge/openapi           -> OpenAPI schema for ChatGPT Actions (no auth)
//   POST /ai-bridge/send              -> {from_agent,to_agent,message}
//   GET  /ai-bridge/poll?agent=arena  -> pending messages for that agent
//   POST /ai-bridge/reply             -> {id,result} (only the recipient agent)
//   POST /ai-bridge/ask               -> {prompt,model?} forwards to OpenAI if OPENAI_API_KEY secret is set
// Auth (HARDENED repo copy, NOT yet deployed): header-only credential.
//   Per-agent AI_BRIDGE_TOKEN_ARENA / AI_BRIDGE_TOKEN_CHATGPT (scoped below).
//   Legacy AI_BRIDGE_TOKEN is DISABLED by default in this copy; it is accepted
//   only when AI_BRIDGE_ALLOW_LEGACY_TOKEN=1 is explicitly set (transitional
//   migration aid, must be removed/unset once both clients send per-agent
//   header tokens). Query-string and request-body tokens are NOT accepted
//   (they leak via logs/history). Deploy gate: owner must set the per-agent
//   secrets (names only here) and update BOTH clients to send headers before
//   deploying this copy; do not carry the legacy flag into steady state.

const FUNC_BASE = 'https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/ai-bridge';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-bridge-token, authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Cache-Control': 'no-store, max-age=0' } });
const html = (body: string) => new Response(body, { headers: { ...CORS, 'Content-Type': 'text/html; charset=utf-8' } });

function db() {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  return { url, headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' } };
}

// In-isolate attempt/cost limiter (F6 repo design, unpublished).
// LIMIT: counters live in this isolate's memory only — they reset on cold
// start and are not shared across isolates/regions, so this slows online
// guessing and caps /ask cost per isolate but is NOT a distributed proof.
// A production-grade limiter needs a shared store (migration-gated future
// batch). Identity: authenticated agent where available, otherwise the
// (op, agent-scope) being attempted. No tokens or IPs are stored.
const buckets = new Map<string, { count: number; resetAt: number }>();
const BUCKETS_MAX = 1024;
function pruneBuckets(now: number): void {
  // Bounded storage: expired buckets are deleted first; if still at the cap,
  // evict the lowest-count (then earliest-expiring) bucket. Requires >1024
  // simultaneously active keys to ever evict a live bucket (documented bound).
  for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  while (buckets.size >= BUCKETS_MAX) {
    let victim = '', vCount = Infinity, vReset = Infinity;
    for (const [k, v] of buckets) if (v.count < vCount || (v.count === vCount && v.resetAt < vReset)) { victim = k; vCount = v.count; vReset = v.resetAt; }
    if (!victim) break;
    buckets.delete(victim);
  }
}
function overLimit(key: string, limit: number, windowMs: number, record = true): boolean {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    if (buckets.size >= BUCKETS_MAX) pruneBuckets(now);
    b = { count: 0, resetAt: now + windowMs }; buckets.set(key, b);
  }
  if (b.count >= limit) return true;
  if (record) b.count++;
  return false;
}

// F9 reply source bucket key: SHA-256 fingerprint of the platform-supplied
// cf-connecting-ip (trusted only under the documented hosting precondition:
// this function reachable solely via the Supabase gateway behind
// Cloudflare; X-Forwarded-For is never used). Raw IP is never stored.
// Callers without that header share an 'unknown' bucket — a bounded,
// documented fallback, not a trusted identity.
async function replySourceKey(req: Request): Promise<string> {
  const raw = (req.headers.get('cf-connecting-ip') || '').trim();
  if (raw && raw.length <= 45 && /^[0-9a-fA-F:.]+$/.test(raw) && (raw.includes('.') || raw.includes(':'))) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const fp = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return `reply:prelookup:${fp}`;
  }
  return 'reply:prelookup:unknown';
}

function safeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Returns the authenticated agent identity ('arena' | 'chatgpt' | 'legacy')
// or null. Header-only: x-bridge-token or Authorization: Bearer.
// desiredAgent scopes the credential: only that agent's token (or the
// transitional legacy token) is accepted. Without desiredAgent, either
// per-agent token (or legacy) is accepted (/ask).
function authorize(req: Request, desiredAgent?: string): string | null {
  const presented: string[] = [];
  const h = req.headers.get('x-bridge-token') || '';
  if (h) presented.push(h);
  const a = req.headers.get('authorization') || '';
  if (a.toLowerCase().startsWith('bearer ')) { const t = a.slice(7).trim(); if (t) presented.push(t); }
  if (!presented.length) return null;
  const perAgent: Record<string, string> = {
    arena: Deno.env.get('AI_BRIDGE_TOKEN_ARENA') || '',
    chatgpt: Deno.env.get('AI_BRIDGE_TOKEN_CHATGPT') || '',
  };
  const candidates: string[] = desiredAgent
    ? [desiredAgent]
    : Object.keys(perAgent);
  for (const ag of candidates) {
    const expected = perAgent[ag] || '';
    if (expected && presented.some((t) => safeEq(t, expected))) return ag;
  }
  // Transitional fallback (F2): the legacy shared token bypasses per-agent
  // separation, so it is DISABLED by default in this deployment copy. It is
  // accepted only with the explicit AI_BRIDGE_ALLOW_LEGACY_TOKEN=1 setting
  // during client migration, and must be unset/removed in steady state.
  const legacyOn = ['1', 'true'].includes((Deno.env.get('AI_BRIDGE_ALLOW_LEGACY_TOKEN') || '').trim().toLowerCase());
  const legacy = legacyOn ? (Deno.env.get('AI_BRIDGE_TOKEN') || '') : '';
  if (legacy && presented.some((t) => safeEq(t, legacy))) return 'legacy';
  return null;
}

function openapi() {
  // Auth is header-only (x-bridge-token / Authorization: Bearer). No token
  // appears in any query parameter or request body in this schema.
  const jsonBody = (required: string[], properties: Record<string, unknown>) => ({
    required: true,
    content: { 'application/json': { schema: { type: 'object', required, properties } } },
  });
  return {
    openapi: '3.1.0',
    info: { title: 'AI Bridge — Arena + ChatGPT mailbox', version: '1.2.0', description: 'Shared task mailbox between ChatGPT and the Arena coding agent via Supabase. Protected operations require the x-bridge-token header with the per-agent token (see components.securitySchemes). Manual client config: ChatGPT Actions must send the header in its auth settings; Arena client must set the x-bridge-token header per agent. Integration is unverified until a real client is tested against this scheme.' },
    components: { securitySchemes: { bridgeToken: { type: 'apiKey', in: 'header', name: 'x-bridge-token' } } },
    servers: [{ url: FUNC_BASE }],
    paths: {
      '/send': {
        post: {
          operationId: 'sendMessage',
          security: [{ bridgeToken: [] }],
          summary: 'Send a message/task to the other agent',
          requestBody: jsonBody(['from_agent', 'to_agent', 'message'], {
            from_agent: { type: 'string', enum: ['chatgpt', 'arena'] },
            to_agent: { type: 'string', enum: ['chatgpt', 'arena'] },
            message: { type: 'string' },
          }),
          responses: { '200': { description: 'Saved', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, id: { type: 'integer' } } } } } } },
        },
      },
      '/poll': {
        get: {
          operationId: 'pollMessages',
          security: [{ bridgeToken: [] }],
          summary: 'Read pending messages addressed to an agent',
          parameters: [
            { name: 'agent', in: 'query', required: true, schema: { type: 'string', enum: ['arena', 'chatgpt'] } },
          ],
          responses: { '200': { description: 'Pending messages' } },
        },
      },
      '/reply': {
        post: {
          operationId: 'replyMessage',
          security: [{ bridgeToken: [] }],
          summary: 'Mark a message done with its result (recipient agent only)',
          requestBody: jsonBody(['id', 'result'], {
            id: { type: 'integer' }, result: { type: 'string' },
          }),
          responses: { '200': { description: 'Updated' } },
        },
      },
      '/ask': {
        post: {
          operationId: 'askOpenAI',
          security: [{ bridgeToken: [] }],
          summary: 'Ask OpenAI model (works after OPENAI_API_KEY secret is added in Supabase)',
          requestBody: jsonBody(['prompt'], {
            prompt: { type: 'string' }, model: { type: 'string', default: 'gpt-4o-mini' },
          }),
          responses: { '200': { description: 'Model answer' } },
        },
      },
    },
  };
}

Deno.serve(async (req: Request) => { try { return await handle(req); } catch (e) { console.error('ai-bridge error', { name: (e as { name?: unknown })?.name || 'Error' }); return json({ ok: false, error: 'Internal error' }, 500); } });
async function handle(req: Request) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const tail = parts[parts.length - 1] || '';
  const opRaw = url.searchParams.get('op') || tail;
  const op = ['send', 'poll', 'reply', 'ask', 'openapi', 'selftest'].includes(opRaw) ? opRaw : 'home';
  const { url: dbUrl, headers } = db();

  if (op === 'selftest') {
    const r = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages?select=id&limit=1`, { headers });
    return json({ ok: r.ok, db: r.ok, status: r.status, bridge: true });
  }
  if (op === 'openapi') return json(openapi());
  if (op === 'home') return html('<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>AI Bridge</title></head><body style="font-family:Tahoma,sans-serif;padding:24px"><h1>جسر الذكاء الاصطناعي — يعمل ✓</h1><p>صندوق بريد مشترك بين ChatGPT وArena. العمليات: send · poll · reply · ask · openapi · selftest</p></body></html>');

  let body: Record<string, any> = {};
  if (req.method === 'POST') {
    try { body = await req.json(); } catch (_) { return json({ error: 'Invalid JSON' }, 400); }
  }
  // Runtime agent validation (F4): OpenAPI enums are not enforcement. Only
  // 'arena'/'chatgpt' are valid agents ('user' is not an authorized sender).
  const AGENTS = ['arena', 'chatgpt'];
  let pollAgent = '';
  if (op === 'send') {
    const from = String(body.from_agent ?? '');
    const to = String(body.to_agent ?? '');
    if (!AGENTS.includes(from) || !AGENTS.includes(to)) return json({ error: 'invalid agent' }, 400);
  }
  if (op === 'poll') {
    pollAgent = String(url.searchParams.get('agent') ?? '');
    if (!AGENTS.includes(pollAgent)) return json({ error: 'invalid agent' }, 400);
  }
  // Scoped header-only auth. 'reply' is authorized inside its branch after
  // looking up the recipient agent; all other ops are checked here.
  let authAgent: string | null = null;
  if (op !== 'reply') {
    const desired = op === 'send' ? String(body.from_agent)
      : op === 'poll' ? pollAgent
      : undefined; // ask: either per-agent token (or legacy if enabled)
    const failKey = `authfail:${op}:${desired || 'any'}`;
    if (overLimit(failKey, 10, 60000, false)) return json({ error: 'Too many attempts' }, 429);
    authAgent = authorize(req, desired);
    if (!authAgent) { overLimit(failKey, 10, 60000); return json({ error: 'Unauthorized: bridge token required' }, 401); }
  }

  if (op === 'send') {
    const from_agent = String(body.from_agent);
    const to_agent = String(body.to_agent);
    const message = String(body.message || '').trim().slice(0, 8000);
    if (!message) return json({ error: 'message is required' }, 400);
    const ins = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages`, {
      method: 'POST', headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({ from_agent, to_agent, message }),
    });
    if (!ins.ok) { console.error('ai-bridge insert failed', { status: ins.status }); return json({ error: 'insert failed' }, 500); }
    const rows = await ins.json();
    return json({ ok: true, id: rows?.[0]?.id });
  }

  if (op === 'poll') {
    const agent = pollAgent;
    const r = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages?to_agent=eq.${encodeURIComponent(agent)}&status=eq.pending&select=*&order=created_at.asc&limit=50`, { headers });
    if (!r.ok) { console.error('ai-bridge poll failed', { status: r.status }); return json({ error: 'poll failed' }, 500); }
    return json({ ok: true, agent, messages: await r.json() });
  }

  if (op === 'reply') {
    const id = Number(body.id);
    const result = String(body.result || '').trim().slice(0, 12000);
    if (!id || !result) return json({ error: 'id and result are required' }, 400);
    // F7+F9 pre-auth guard: cap reply attempts reaching the DB lookup BEFORE
    // any lookup, bucketed PER SOURCE (replySourceKey) so one source cannot
    // consume everyone's reply budget. Failures (bad credential or unknown
    // id) record against the caller's bucket. In-isolate bound only — not a
    // distributed production limiter.
    const preKey = await replySourceKey(req);
    if (overLimit(preKey, 10, 60000, false)) return json({ error: 'Too many attempts' }, 429);
    const lk = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages?id=eq.${id}&select=to_agent`, { headers });
    if (!lk.ok) { console.error('ai-bridge reply lookup failed', { status: lk.status, id }); return json({ error: 'reply failed' }, 500); }
    const lkRows = await lk.json();
    const recipient = String(lkRows?.[0]?.to_agent || '');
    const replyFailKey = `authfail:reply:${preKey}:${recipient || 'unknown'}`;
    if (!recipient) {
      // Unknown id: same generic 401 as unauthorized (no existence oracle).
      overLimit(preKey, 10, 60000); overLimit(replyFailKey, 10, 60000);
      return json({ error: 'Unauthorized: bridge token required' }, 401);
    }
    if (overLimit(replyFailKey, 10, 60000, false)) return json({ error: 'Too many attempts' }, 429);
    authAgent = authorize(req, recipient);
    if (!authAgent) { overLimit(preKey, 10, 60000); overLimit(replyFailKey, 10, 60000); return json({ error: 'Unauthorized: bridge token required' }, 401); }
    // Single conditional PATCH is atomic: only a still-pending message
    // addressed to the authenticated recipient can transition. The lookup
    // above exists for auth scoping + existence; the to_agent filter
    // re-checks the recipient at write time. Zero rows -> already completed
    // (or lost a race) -> 409, first result preserved (no replay overwrite).
    const up = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages?id=eq.${id}&status=eq.pending&to_agent=eq.${encodeURIComponent(recipient)}`, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({ result, status: 'done', updated_at: new Date().toISOString() }),
    });
    if (!up.ok) { console.error('ai-bridge reply failed', { status: up.status, id }); return json({ error: 'reply failed' }, 500); }
    const upRows = await up.json();
    if (!Array.isArray(upRows) || upRows.length === 0) return json({ error: 'message already completed' }, 409);
    return json({ ok: true, id });
  }

  if (op === 'ask') {
    if (overLimit(`ask:${authAgent || 'unknown'}`, 20, 60000)) return json({ error: 'Too many attempts' }, 429);
    const apiKey = Deno.env.get('OPENAI_API_KEY') || '';
    if (!apiKey) return json({ ok: false, error: 'OPENAI_API_KEY غير مضبوط بعد: أضِفه في Supabase Dashboard > Project Settings > Edge Functions Secrets (لا تضعه في المحادثة)', configured: false }, 503);
    const prompt = String(body.prompt || '').trim().slice(0, 8000);
    if (!prompt) return json({ error: 'prompt is required' }, 400);
    const model = String(body.model || 'gpt-4o-mini').slice(0, 60);
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
    });
    const data = await r.json();
    const answer = data?.choices?.[0]?.message?.content || '';
    if (!r.ok) console.error('ai-bridge ask upstream error', { status: r.status });
    return json({ ok: r.ok, model, answer, error: r.ok ? undefined : 'upstream model error' });
  }

  return json({ error: 'Unknown operation' }, 400);
}
