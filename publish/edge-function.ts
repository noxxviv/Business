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

const PAGE_URL = 'https://raw.githack.com/noxxviv/Business/caed3b338d41464944701aad6f7901d972ac76a1/site/index.html';
// Admin panel was previously returned as an HTML body, which the gateway
// also downgrades to text/plain. It now lives as site/admin.html and
// ?page=admin redirects there (same static-host rationale as PAGE_URL).
const ADMIN_URL = 'https://raw.githack.com/noxxviv/Business/caed3b338d41464944701aad6f7901d972ac76a1/site/admin.html';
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
      if (name.length < 2 || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email))
        return json({ error: 'الاسم أو البريد غير صحيح' }, 400);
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
        if (value && !/^https?:\\/\\//i.test(value)) return json({ error: 'رابط غير صالح' }, 400);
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
