// Supabase Edge Function: freelancer-os
// Public storefront + order capture + admin panel. No external npm imports.

const BASE = 'https://raw.githubusercontent.com/noxxviv/Business/be536fde415c17e01bd51a08e7b82a75def85a6a/site/';
const FUNC = 'https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/freelancer-os';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: CORS });

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { ...CORS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, max-age=0' },
  });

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

function adminPage(): string {
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>لوحة إدارة منظومة المستقل العربي</title>
<style>
body{font-family:Tahoma,'Segoe UI',sans-serif;background:#f8fafc;color:#1e293b;margin:0;padding:24px}
.wrap{max-width:1000px;margin:auto}h1{color:#14213d;font-size:24px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:20px;margin:16px 0}
input,select{padding:10px;border:1px solid #cbd5e1;border-radius:8px;font-family:inherit;font-size:14px}
button{background:#0f766e;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:700;cursor:pointer;font-family:inherit}
button.sec{background:#475569}table{width:100%;border-collapse:collapse;font-size:13px;margin-top:12px}
th,td{border-bottom:1px solid #e2e8f0;padding:9px;text-align:right}th{background:#0f766e;color:#fff}
small{color:#64748b}.msg{color:#0f766e;font-weight:700;min-height:20px;margin-top:8px}
</style></head><body><div class="wrap">
<h1>لوحة إدارة منظومة المستقل العربي</h1>
<small>الطلبات تُحفظ في قاعدة البيانات، ورابط الدفع يُضبط هنا مباشرة دون تعديل أي ملف.</small>
<div class="card">
  <label>رمز الإدارة: <input type="password" id="token" placeholder="أدخل الرمز" dir="ltr"></label>
  <button id="login">دخول وتحديث</button>
  <div class="msg" id="msg"></div>
</div>
<div class="card" id="settings" hidden>
  <h3>رابط الدفع (Gumroad / Payhip / Sella)</h3>
  <small>عند وضع رابط هنا تتحول أزرار «احصل على المنظومة» إلى رابط دفع مباشر، وإذا تُرك فارغاً تعمل نماذج الطلبات أدناه.</small><br><br>
  <input type="url" id="payurl" placeholder="https://gumroad.com/l/..." dir="ltr" style="width:min(500px,90%)">
  <button id="savepay">حفظ الرابط</button> <button class="sec" id="clearpay">تفعيل نموذج الطلبات</button>
</div>
<div class="card" id="ordersCard" hidden>
  <h3>الطلبات المسجلة (<span id="count">0</span>)</h3>
  <table><thead><tr><th>الرقم</th><th>الباقة</th><th>الاسم</th><th>البريد</th><th>ملاحظة</th><th>الحالة</th><th>التاريخ</th></tr></thead><tbody id="rows"></tbody></table>
</div>
</div><script>
const API = '${FUNC}';
const $ = id => document.getElementById(id);
let T = '';
async function call(payload){
  const r = await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,token:T})});
  return r.json();
}
async function refresh(){
  const d = await call({action:'admin',op:'get'});
  if(!d.ok){ $('msg').textContent=d.error||'رمز غير صحيح'; return; }
  $('settings').hidden=false; $('ordersCard').hidden=false;
  $('payurl').value=d.payment_url||'';
  const orders = Array.isArray(d.orders) ? d.orders : [];
  $('count').textContent=String(orders.length);
  const tbody = $('rows');
  tbody.replaceChildren();
  for (const o of orders) {
    const tr = document.createElement('tr');
    const values = [o.order_code, o.plan, o.buyer_name, o.buyer_email, o.note || '—', o.status, String(o.created_at || '').slice(0,10)];
    values.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = String(value ?? '');
      if (index === 0 || index === 3) td.dir = 'ltr';
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }
  if (orders.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.textContent = 'لا توجد طلبات بعد';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
  $('msg').textContent='تم التحديث ✓';
}
$('login').onclick=()=>{T=$('token').value.trim();refresh()};
$('savepay').onclick=async()=>{const d=await call({action:'admin',op:'set_payment',value:$('payurl').value.trim()});$('msg').textContent=d.ok?'تم حفظ رابط الدفع ✓':(d.error||'خطأ')};
$('clearpay').onclick=async()=>{const d=await call({action:'admin',op:'set_payment',value:''});$('msg').textContent=d.ok?'تم تفعيل نموذج الطلبات ✓':(d.error||'خطأ');$('payurl').value=''};
</script></body></html>`;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);

  if (req.method === 'GET') {
    const asset = url.searchParams.get('asset');
    const page = url.searchParams.get('page');

    if (page === 'admin') return html(adminPage());

    if (asset === 'settings') return json({ payment_url: await getPaymentUrl() });

    if (asset === 'selftest') {
      const { url: dbUrl, headers } = db();
      const r = await fetch(`${dbUrl}/rest/v1/fos_orders?select=id&limit=1`, { headers });
      return json({ ok: r.ok, db: r.ok, status: r.status, storefront: true });
    }

    // Serve the storefront from pinned GitHub commit, rewriting relative asset links
    const r = await fetch(BASE + 'index.html');
    if (!r.ok) return json({ error: 'Source unavailable', status: r.status }, 502);
    let pageHtml = await r.text();
    // Rewrite ONLY href/src asset references. (Previously `content=` was
    // included, which corrupted <meta name="viewport" content="..."> and
    // description metas by prefixing them with the asset BASE URL.)
    pageHtml = pageHtml.replace(
      /(\s(?:href|src)=")(?!https?:|#|mailto:|data:)([^"]+)"/g,
      (_m, p1, p2) => `${p1}${BASE}${p2}"`
    );
    // og:image is the only meta whose content is an asset URL: rewrite it specifically.
    pageHtml = pageHtml.replace(
      /(property="og:image" content=")(?!https?:)([^"]+)"/,
      (_m, p1, p2) => `${p1}${BASE}${p2}"`
    );
    const inlineConfig = `<script>window.STORE_CONFIG={API_URL:"${FUNC}",CONTACT_EMAIL:"hello@example.com",CURRENCY_LABEL:"$",PRICES:{basic:19,pro:39,full:69}};</script>`;
    pageHtml = pageHtml.replace('<script src="' + BASE + 'config.js"></script>', inlineConfig);
    return html(pageHtml);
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
      const code = 'FOS-' + Math.random().toString(36).slice(2, 8).toUpperCase();
      const ins = await fetch(`${dbUrl}/rest/v1/fos_orders`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'return=representation' },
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
          method: 'PATCH',
          headers,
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
