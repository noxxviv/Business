// Regression tests for site/admin.html inline script.
// Run from repo root:  node publish/admin-panel.test.mjs
// Minimal fake DOM + fetch stub; executes the real inline script extracted
// from admin.html. Verifies: no HTML sinks, malicious order fields render as
// inert text, malformed payloads degrade safely, server error text is never
// interpreted as markup, and the admin token goes in the POST body only.

import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../site/admin.html', import.meta.url), 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
if (!scriptMatch) { console.error('FAIL: no inline script found'); process.exit(1); }
const script = scriptMatch[1];

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

function makeHarness(fetchImpl) {
  const byId = {};
  const created = [];
  function makeEl(tag = 'div') {
    const el = {
      tagName: tag.toUpperCase(), children: [], textContent: '', value: '',
      hidden: false, dir: '', colSpan: 0, style: {}, onclick: null,
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...kids) { this.children = [...kids]; },
    };
    created.push(el);
    return el;
  }
  const document = {
    getElementById: (id) => (byId[id] ||= makeEl('div')),
    createElement: (tag) => makeEl(tag),
  };
  const calls = [];
  const fetchStub = async (url, init) => { calls.push({ url, init }); return fetchImpl(url, init); };
  const run = new Function('document', 'fetch', script);
  run(document, fetchStub);
  return { byId, created, calls, document };
}
const jsonRes = (payload) => ({ json: async () => payload });

// A1 static: no HTML/script sinks anywhere in the inline script
check('A1 no innerHTML/outerHTML/insertAdjacentHTML/document.write/eval',
  !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(/.test(script));

// A2 malicious buyer fields render as inert text; no img/script elements created
{
  const evilName = '<img src=x onerror="alert(1)">';
  const evilNote = '</td><script>alert(2)<\/script>';
  const h = makeHarness(async () => jsonRes({
    ok: true, payment_url: '',
    orders: [{ order_code: 'FOS-1', plan: 'pro', buyer_name: evilName, buyer_email: 'a@b.c', note: evilNote, status: 'new', created_at: '2026-01-01T00:00:00Z' }],
  }));
  h.byId.token ??= null;
  h.document.getElementById('token').value = 'admintok';
  h.document.getElementById('login').onclick();
  await flush();
  const rows = h.document.getElementById('rows').children;
  const tds = rows[0]?.children || [];
  check('A2 malicious name rendered as verbatim textContent', tds[2]?.textContent === evilName, JSON.stringify(tds[2]?.textContent));
  check('A2b malicious note rendered as verbatim textContent', tds[4]?.textContent === evilNote);
  check('A2c no img/script elements were created', !h.created.some((e) => e.tagName === 'IMG' || e.tagName === 'SCRIPT'));
  check('A2d token sent in POST body JSON, never in URL',
    h.calls.length > 0 && (h.calls[0].init.body || '').includes('"token":"admintok"') && !h.calls[0].url.includes('admintok'),
    JSON.stringify(h.calls[0]));
  check('A2e count shows 1', h.document.getElementById('count').textContent === '1');
}

// A3 missing orders field -> guarded empty state
{
  const h = makeHarness(async () => jsonRes({ ok: true, payment_url: '' }));
  h.document.getElementById('token').value = 'x';
  h.document.getElementById('login').onclick();
  await flush();
  const rows = h.document.getElementById('rows').children;
  check('A3 orders undefined -> count 0 + empty-state row',
    h.document.getElementById('count').textContent === '0' && (rows[0]?.children[0]?.textContent || '').includes('لا توجد طلبات'));
}

// A4 non-array orders -> guarded, no crash
{
  const h = makeHarness(async () => jsonRes({ ok: true, payment_url: '', orders: { length: 3 } }));
  h.document.getElementById('token').value = 'x';
  h.document.getElementById('login').onclick();
  await flush();
  check('A4 orders non-array -> count 0 (Array.isArray guard)', h.document.getElementById('count').textContent === '0');
}

// A5 server error text displayed as inert text only (not markup)
{
  const evilErr = '<script>alert(3)<\/script> boom';
  const h = makeHarness(async () => jsonRes({ ok: false, error: evilErr }));
  h.document.getElementById('token').value = 'bad';
  h.document.getElementById('login').onclick();
  await flush();
  check('A5 error shown via textContent verbatim, no script element',
    h.document.getElementById('msg').textContent === evilErr &&
    !h.created.some((e) => e.tagName === 'SCRIPT'));
}

// A6 null/undefined order fields -> empty strings, no crash, no "null"/"undefined" text
{
  const h = makeHarness(async () => jsonRes({
    ok: true, payment_url: '',
    orders: [{ order_code: null, plan: undefined, buyer_name: null, buyer_email: undefined, note: null, status: null, created_at: null }],
  }));
  h.document.getElementById('token').value = 'x';
  h.document.getElementById('login').onclick();
  await flush();
  const tds = h.document.getElementById('rows').children[0]?.children || [];
  check('A6 null fields -> empty cells (no null/undefined leak)',
    tds.length === 7 && tds.every((td) => td.textContent !== 'null' && td.textContent !== 'undefined'),
    JSON.stringify(tds.map((t) => t.textContent)));
}

// A7 token input is a password field (not echoed on screen)
check('A7 token input type=password', /<input type="password" id="token"/.test(html));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
