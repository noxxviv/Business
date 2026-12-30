// Supabase Edge Function: freelancer-os
// API backend (orders/settings/admin) + root redirect to the statically
// hosted storefront page. No external npm imports.
//
// Why redirect? The Supabase gateway rewrites any text/html (or xhtml)
// response to text/plain — verified with probe variants (JSON/CSS pass
// through, HTML never does). Browsers therefore show edge-served HTML as
// source text with Latin-1-garbled Arabic. So the storefront page is
// served as static files from raw.githack (real text/html; charset=utf-8)
// at a pinned commit, and this function 302-redirects the root URL there,
// while remaining the API backend via FUNC below.

const PAGE_URL = 'https://raw.githack.com/noxxviv/Business/77b7060d590087b281ce1a2985425612bf6db940/site/index.html';
// Admin panel was previously returned as an HTML body, which the gateway
// also downgrades to text/plain. It now lives as site/admin.html and
// ?page=admin redirects there (same static-host rationale as PAGE_URL).
const ADMIN_URL = 'https://raw.githack.com/noxxviv/Business/77b7060d590087b281ce1a2985425612bf6db940/site/admin.html';
const FUNC = 'https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/freelancer-os';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const json = (data: unknown, status = 200) => {
  const h = new Headers(CORS);
  h.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { status, headers: h });
};

function db() {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  return { url, headers };
}

async function getPaymentUrl(): Promise<string> {
  const { url, headers } = db();
  const r = await fetch(`${url}/rest/v1/fos_settings?key=eq.payment_url&select=value`, { headers });
  if (!r.ok) return '';
  const rows = await r.json();
  return rows?.[0]?.value || '';
}

// --- Rate limiting (order endpoint only) ---
// Client-IP source determination (researched 2026-12-31; evidence in TASKS.md):
// Supabase hosted Edge Functions sit behind Cloudflare. The header
// cf-connecting-ip is set by Cloudflare from the real TCP connection and a
// client-supplied value is overwritten by the edge, so it is NOT controlled
// by the caller. Supabase's own docs now recommend reading exactly this
// header for IP-based limits and warn that the first X-Forwarded-For entry
// is spoofable (Cloudflare appends to it, keeping client-sent values).
// The last X-Forwarded-For entry is an internal hop that changes per
// request, and Deno connInfo.remoteAddr only shows infrastructure
// addresses. Therefore ONLY cf-connecting-ip is trusted here: if it is
// absent or unparseable, the request has no trustworthy IP and fails
// closed (no order is created).
//
// Fingerprints are HMAC-SHA-256 hex of the normalized IP (full IPv4 /
// IPv6 /64 prefix) under the Supabase secret FOS_RATE_HMAC_KEY. Raw IPs
// are never stored. Counting is atomic in Postgres (advisory lock per
// fingerprint inside fos_rate_limit_consume); limits: 5 accepted orders
// per sliding hour and 20 per sliding 24h per fingerprint.

function normalizeIp(raw: string): string | null {
  const ip = raw.trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return ip.split('.').every((o) => Number(o) <= 255) ? ip : null;
  }
  if (!ip.includes(':') || ip.includes('.')) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const parse = (txt: string): string[] => (txt === '' ? [] : txt.split(':'));
  let groups = parse(halves[0]);
  if (halves.length === 2) {
    const tail = parse(halves[1]);
    const missing = 8 - (groups.length + tail.length);
    if (missing < 1) return null;
    groups = [...groups, ...Array(missing).fill('0'), ...tail];
  }
  if (groups.length !== 8) return null;
  for (const g of groups) if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
  return groups.slice(0, 4).map((g) => g.toLowerCase().padStart(4, '0')).join(':') + '::/64';
}

function clientIp(req: Request): string | null {
  const cf = req.headers.get('cf-connecting-ip');
  if (!cf) return null;
  return normalizeIp(cf);
}

async function ipFingerprint(ip: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(ip));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

type RateResult = 'allowed' | 'limited' | 'unavailable';

async function consumeRateLimit(req: Request): Promise<RateResult> {
  const secret = Deno.env.get('FOS_RATE_HMAC_KEY') || '';
  if (!secret) return 'unavailable';
  const ip = clientIp(req);
  if (!ip) return 'unavailable';
  let hash: string;
  try {
    hash = await ipFingerprint(ip, secret);
  } catch (_) {
    return 'unavailable';
  }
  const { url, headers } = db();
  try {
    const r = await fetch(`${url}/rest/v1/rpc/fos_rate_limit_consume`, {
      method: 'POST', headers, body: JSON.stringify({ p_ip_hash: hash }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return 'unavailable';
    const data = await r.json();
    if (data === true) return 'allowed';
    if (data === false) return 'limited';
    return 'unavailable';
  } catch (_) {
    return 'unavailable';
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    const asset = url.searchParams.get('asset');
    const page = url.searchParams.get('page');

    if (page === 'admin') return new Response(null, { status: 302, headers: { Location: ADMIN_URL } });

    if (asset === 'settings') return json({ payment_url: await getPaymentUrl() });

    if (asset === 'selftest') {
      const { url: dbUrl, headers } = db();
      const r = await fetch(`${dbUrl}/rest/v1/fos_orders?select=id&limit=1`, { headers });
      return json({ ok: r.ok, db: r.ok, status: r.status, storefront: true });
    }

    // Storefront root: redirect to the statically hosted page (see PAGE_URL).
    // The gateway passes 302 + Location through intact (probe-verified),
    // while any HTML body would be forced to text/plain (see top comment).
    return new Response(null, { status: 302, headers: { Location: PAGE_URL } });
  }

  if (req.method === 'POST') {
    let body: Record<string, any>;
    try { body = await req.json(); } catch (_) { return json({ error: 'Invalid JSON' }, 400); }
    const { url: dbUrl, headers } = db();

    if (body.action === 'order') {
      const name = String(body.name || '').trim().slice(0, 120);
      const email = String(body.email || '').trim().slice(0, 180);
      const plan = ['basic', 'pro', 'full'].includes(body.plan) ? body.plan : 'pro';
      const note = String(body.note || '').trim().slice(0, 1000);
      if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json({ error: 'الاسم أو البريد غير صحيح' }, 400);
      // Rate limit BEFORE creating any order row. Fail closed: if the
      // check cannot be performed (no trustworthy IP, missing secret, or
      // DB error), no order is created.
      const rl = await consumeRateLimit(req);
      if (rl === 'limited') return json({ error: 'طلبات كثيرة حالياً، يرجى المحاولة لاحقاً.' }, 429);
      if (rl !== 'allowed') return json({ error: 'تعذر استقبال الطلب حالياً، يرجى المحاولة لاحقاً.' }, 503);
      const code = 'FOS-' + Math.random().toString(36).slice(2, 8).toUpperCase();
      const ins = await fetch(`${dbUrl}/rest/v1/fos_orders`, {
        method: 'POST', headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify({ order_code: code, plan, buyer_name: name, buyer_email: email, note }),
      });
      if (!ins.ok) return json({ error: 'تعذّر حفظ الطلب' }, 500);
      return json({ ok: true, code });
    }

    if (body.action === 'admin') {
      const expected = Deno.env.get('FOS_ADMIN_TOKEN') || '';
      if (!expected || String(body.token || '') !== expected)
        return json({ error: 'رمز الإدارة غير صحيح' }, 401);
      const op = body.op;
      if (op === 'get') {
        const [o, s] = await Promise.all([
          fetch(`${dbUrl}/rest/v1/fos_orders?select=*&order=created_at.desc&limit=200`, { headers }),
          fetch(`${dbUrl}/rest/v1/fos_settings?key=eq.payment_url&select=value`, { headers }),
        ]);
        const orders = await o.json();
        const settings = await s.json();
        return json({ ok: true, orders, payment_url: settings?.[0]?.value || '' });
      }
      if (op === 'set_payment') {
        const value = String(body.value || '').trim().slice(0, 500);
        if (value && !/^https?:\/\//i.test(value)) return json({ error: 'رابط غير صالح' }, 400);
        const up = await fetch(`${dbUrl}/rest/v1/fos_settings?key=eq.payment_url`, {
          method: 'PATCH', headers,
          body: JSON.stringify({ value, updated_at: new Date().toISOString() }),
        });
        if (!up.ok) return json({ error: 'تعذّر الحفظ' }, 500);
        return json({ ok: true });
      }
      return json({ error: 'عملية غير معروفة' }, 400);
    }

    return json({ error: 'إجراء غير معروف' }, 400);
  }

  return json({ error: 'Method not allowed' }, 405);
});
