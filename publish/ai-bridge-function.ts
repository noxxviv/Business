// Supabase Edge Function: ai-bridge
// Shared mailbox between Arena agent and ChatGPT (Custom GPT Action or API).
// Endpoints:
//   GET  /ai-bridge/selftest          -> health check (no auth)
//   GET  /ai-bridge/openapi           -> OpenAPI schema for ChatGPT Actions (no auth)
//   POST /ai-bridge/send              -> {from_agent,to_agent,message,token}
//   GET  /ai-bridge/poll?agent=arena  -> pending messages (+token header/query)
//   POST /ai-bridge/reply             -> {id,result,token}
//   POST /ai-bridge/ask               -> {prompt,model?,token} forwards to OpenAI if OPENAI_API_KEY secret is set
// Auth: header x-bridge-token OR Authorization: Bearer <token> OR ?token= (fallback for GPT Actions)

const FUNC_BASE = 'https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/ai-bridge';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-bridge-token, authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: CORS });
const html = (body: string) => new Response(body, { headers: { ...CORS, 'Content-Type': 'text/html; charset=utf-8' } });

function db() {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  return { url, headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' } };
}

function authed(req: Request, url: URL, body?: Record<string, any>): boolean {
  const expected = Deno.env.get('AI_BRIDGE_TOKEN') || '';
  if (!expected) return false;
  const h = req.headers.get('x-bridge-token') || '';
  const a = req.headers.get('authorization') || '';
  const bearer = a.toLowerCase().startsWith('bearer ') ? a.slice(7).trim() : '';
  const q = url.searchParams.get('token') || '';
  const b = body ? String(body.token || '') : '';
  return [h, bearer, q, b].some((t) => t && t === expected);
}

function openapi() {
  return {
    openapi: '3.1.0',
    info: { title: 'AI Bridge — Arena + ChatGPT mailbox', version: '1.0.0', description: 'Shared task mailbox between ChatGPT and the Arena coding agent via Supabase.' },
    servers: [{ url: FUNC_BASE }],
    paths: {
      '/send': {
        post: {
          operationId: 'sendMessage',
          summary: 'Send a message/task to the other agent',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['from_agent', 'to_agent', 'message'], properties: {
            from_agent: { type: 'string', enum: ['chatgpt', 'arena', 'user'] },
            to_agent: { type: 'string', enum: ['chatgpt', 'arena'] },
            message: { type: 'string' },
            token: { type: 'string' } } } } },
          responses: { '200': { description: 'Saved', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, id: { type: 'integer' } } } } } } },
        },
      },
      '/poll': {
        get: {
          operationId: 'pollMessages',
          summary: 'Read pending messages addressed to an agent',
          parameters: [
            { name: 'agent', in: 'query', required: true, schema: { type: 'string', enum: ['arena', 'chatgpt'] } },
            { name: 'token', in: 'query', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Pending messages' } },
        },
      },
      '/reply': {
        post: {
          operationId: 'replyMessage',
          summary: 'Mark a message done with its result',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['id', 'result'], properties: {
            id: { type: 'integer' }, result: { type: 'string' }, token: { type: 'string' } } } } },
          responses: { '200': { description: 'Updated' } },
        },
      },
      '/ask': {
        post: {
          operationId: 'askOpenAI',
          summary: 'Ask OpenAI model (works after OPENAI_API_KEY secret is added in Supabase)',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['prompt'], properties: {
            prompt: { type: 'string' }, model: { type: 'string', default: 'gpt-4o-mini' }, token: { type: 'string' } } } } },
          responses: { '200': { description: 'Model answer' } },
        },
      },
    },
  };
}

Deno.serve(async (req: Request) => { try { return await handle(req); } catch (e) { return json({ ok: false, error: String(e) }, 500); } });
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
  if (!authed(req, url, body)) return json({ error: 'Unauthorized: bridge token required' }, 401);

  if (op === 'send') {
    const from_agent = String(body.from_agent || 'chatgpt').slice(0, 30);
    const to_agent = String(body.to_agent || 'arena').slice(0, 30);
    const message = String(body.message || '').trim().slice(0, 8000);
    if (!message) return json({ error: 'message is required' }, 400);
    const ins = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages`, {
      method: 'POST', headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({ from_agent, to_agent, message }),
    });
    if (!ins.ok) return json({ error: 'insert failed', detail: await ins.text() }, 500);
    const rows = await ins.json();
    return json({ ok: true, id: rows?.[0]?.id });
  }

  if (op === 'poll') {
    const agent = String(url.searchParams.get('agent') || body.agent || 'arena').slice(0, 30);
    const r = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages?to_agent=eq.${encodeURIComponent(agent)}&status=eq.pending&select=*&order=created_at.asc&limit=50`, { headers });
    if (!r.ok) return json({ error: 'poll failed', detail: await r.text() }, 500);
    return json({ ok: true, agent, messages: await r.json() });
  }

  if (op === 'reply') {
    const id = Number(body.id);
    const result = String(body.result || '').trim().slice(0, 12000);
    if (!id || !result) return json({ error: 'id and result are required' }, 400);
    const up = await fetch(`${dbUrl}/rest/v1/ai_bridge_messages?id=eq.${id}`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ result, status: 'done', updated_at: new Date().toISOString() }),
    });
    if (!up.ok) return json({ error: 'reply failed', detail: await up.text() }, 500);
    return json({ ok: true, id });
  }

  if (op === 'ask') {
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
    return json({ ok: r.ok, model, answer, raw_error: r.ok ? undefined : data?.error?.message });
  }

  return json({ error: 'Unknown operation' }, 400);
});
