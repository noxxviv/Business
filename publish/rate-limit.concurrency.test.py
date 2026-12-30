#!/usr/bin/env python3
"""Real-Postgres concurrency tests for the atomic order+rate RPC.

Run (creates a throwaway local Postgres via pgserver; nothing touches Supabase):
    pip install pgserver "psycopg[binary]"
    python3 publish/rate-limit.concurrency.test.py

Covers: concurrent creates (exactly 5 pass), per-fingerprint isolation,
and quota rollback when order insertion fails inside the transaction.
"""
import pgserver, psycopg
from concurrent.futures import ThreadPoolExecutor
import threading, tempfile, os

MIGRATION = os.environ.get(
    'RL_MIGRATION',
    os.path.join(os.path.dirname(os.path.abspath(__file__)), 'rate-limit-migration.sql'))

srv = pgserver.get_server(tempfile.mkdtemp(prefix='rlpg-'))
uri = srv.get_uri()
print('local postgres up')

def conn():
    return psycopg.connect(uri)

fails = []
def check(name, cond, extra=''):
    print(('PASS ' if cond else 'FAIL ') + name + ((' ' + str(extra)) if not cond else ''))
    if not cond: fails.append(name)

c = conn()
for role in ('anon', 'authenticated', 'service_role'):
    try:
        c.execute(f'create role {role} nologin'); c.commit()
    except Exception:
        c.rollback()
# Mirror of production fos_orders (test-only NOT NULL buyer_email to force failures)
c.execute("""
  create table public.fos_orders (
    id bigint generated always as identity primary key,
    order_code text unique,
    plan text, buyer_name text, buyer_email text not null, note text,
    status text not null default 'new',
    created_at timestamptz not null default now())""")
c.execute(open(MIGRATION, encoding='utf-8').read())
c.commit()
print('migration applied to local test DB')

def create(h, email):
    with conn() as cc:
        with cc.cursor() as cur:
            cur.execute('select status, order_code from public.fos_create_order_consume_rate(%s,%s,%s,%s,%s)',
                        (h, 'pro', 'Test User', email, 'note'))
            return cur.fetchone()

def counts(h):
    with conn() as cc:
        o = cc.execute('select count(*) from public.fos_orders').fetchone()[0]
        r = cc.execute('select count(*) from public.fos_rate_log where ip_hash=%s', (h,)).fetchone()[0]
        return o, r

# C1: 12 simultaneous creates, same fingerprint -> exactly 5 created
h = 'f' * 64
barrier = threading.Barrier(12)
def work1(i):
    barrier.wait()
    return create(h, f'u{i}@b.co')
with ThreadPoolExecutor(max_workers=12) as ex:
    res = list(ex.map(work1, range(12)))
created = [r for r in res if r[0] == 'created']
limited = [r for r in res if r[0] == 'limited']
check('C1 exactly 5 created / 7 limited', len(created) == 5 and len(limited) == 7, res)
check('C1 codes unique', len({r[1] for r in created}) == 5, created)
o, r_ = counts(h)
check('C1 orders==5 and rate==5 (atomic pair)', o == 5 and r_ == 5, (o, r_))

# C2: two fingerprints in parallel -> 5 each, isolated
hA, hB = '1' * 64, '2' * 64
barrier2 = threading.Barrier(16)
def work2(item):
    hh, i = item
    barrier2.wait()
    return hh, create(hh, f'x{i}@b.co')
items = [(hA, i) for i in range(8)] + [(hB, i) for i in range(8)]
with ThreadPoolExecutor(max_workers=16) as ex:
    res2 = list(ex.map(work2, items))
a_ok = sum(1 for hh, r in res2 if hh == hA and r[0] == 'created')
b_ok = sum(1 for hh, r in res2 if hh == hB and r[0] == 'created')
check('C2 per-fingerprint isolation', a_ok == 5 and b_ok == 5, (a_ok, b_ok))

# C3: insert failure inside transaction -> quota NOT consumed, no order row
hF = '3' * 64
o_before, r_before = counts(hF)
threw = False
try:
    create(hF, None)  # buyer_email NOT NULL in test mirror -> insert fails
except Exception:
    threw = True
o_after, r_after = counts(hF)
check('C3 failing create raises', threw)
check('C3 quota intact after failure', o_after == o_before and r_after == r_before, (o_before, r_before, o_after, r_after))
st, code = create(hF, 'ok@b.co')
check('C3 valid create after failure succeeds', st == 'created' and code.startswith('FOS-'))

c.close()
srv.cleanup()
print('local postgres stopped')
print('FAILURES:', fails if fails else 'none')
raise SystemExit(1 if fails else 0)
