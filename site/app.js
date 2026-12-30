(function () {
  const cfg = window.STORE_CONFIG || {};
  const prices = cfg.PRICES || { basic: 19, pro: 39, full: 69 };
  const cur = cfg.CURRENCY_LABEL || '$';
  const API = cfg.API_URL || '';

  document.querySelectorAll('[data-price]').forEach(el => { el.textContent = prices[el.dataset.price] ?? ''; });
  document.querySelectorAll('[data-cur]').forEach(el => { el.textContent = cur; });
  document.querySelectorAll('[data-contact]').forEach(el => {
    if (cfg.CONTACT_EMAIL) el.href = 'mailto:' + cfg.CONTACT_EMAIL;
  });

  // Tabs
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.panel');
  tabs.forEach(t => t.addEventListener('click', () => {
    tabs.forEach(x => x.classList.remove('active'));
    panels.forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    document.querySelector('[data-panel="' + t.dataset.tab + '"]').classList.add('active');
  }));

  const modal = document.getElementById('launchModal');
  const status = document.getElementById('copyStatus');
  const orderForm = document.getElementById('orderForm');
  const orderPlan = document.getElementById('orderPlan');
  let paymentUrl = '';

  // Load live payment setting from the deployed backend (no file editing needed)
  if (API) {
    fetch(API + '?asset=settings').then(r => r.json()).then(d => {
      if (d && d.payment_url) paymentUrl = d.payment_url;
    }).catch(() => {});
  }

  document.querySelectorAll('[data-buy]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      if (paymentUrl) { window.open(paymentUrl, '_blank', 'noopener'); return; }
      if (orderPlan) orderPlan.value = btn.dataset.buy || 'pro';
      if (status) status.textContent = '';
      modal.hidden = false;
    });
  });
  document.querySelectorAll('[data-close]').forEach(el => {
    el.addEventListener('click', () => { modal.hidden = true; });
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') modal.hidden = true; });

  if (orderForm) orderForm.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = document.getElementById('orderSubmit');
    btn.disabled = true; btn.textContent = 'جارٍ التسجيل…';
    status.textContent = '';
    const fd = new FormData(orderForm);
    const payload = {
      action: 'order',
      name: String(fd.get('name') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      plan: String(fd.get('plan') || 'pro'),
      note: String(fd.get('note') || '').trim()
    };
    try {
      if (!API) throw new Error('الخدمة غير متصلة');
      const r = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || 'تعذّر إرسال الطلب');
      status.textContent = 'تم تسجيل طلبك رقم ' + d.code + ' ✓ سنراجع طلبك ونتواصل معك على بريدك لإتمام الشراء.';
      orderForm.reset();
    } catch (err) {
      status.textContent = 'تعذّر إرسال الطلب: ' + err.message + ' — يرجى المحاولة لاحقاً.';
    } finally {
      btn.disabled = false; btn.textContent = 'تأكيد الطلب';
    }
  });
})();
