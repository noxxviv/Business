(function () {
  const cfg = window.STORE_CONFIG || {};
  const prices = cfg.PRICES || { basic: 19, pro: 39, full: 69 };
  const cur = cfg.CURRENCY_LABEL || '$';

  document.querySelectorAll('[data-price]').forEach(el => {
    el.textContent = prices[el.dataset.price] ?? '';
  });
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

  // Checkout
  const modal = document.getElementById('launchModal');
  const productDescription = `منظومة المستقل العربي — Freelancer OS
حقيبة أعمال رقمية متكاملة للمستقلين العرب:

• ملف Excel بـ9 أوراق ومعادلات حية: حاسبة تسعير + 3 باقات، لوحة تحكم، إدارة عملاء CRM، إدارة مشاريع، سجل فواتير، الدخل والمصروفات، مقدّر الضريبة، خطة محتوى ودليل استخدام.
• الدليل العملي (7 فصول): التسعير، العقود، التحصيل، إدارة العملاء، الضرائب، الذكاء الاصطناعي وخطة 30 يوماً.
• 4 قوالب قابلة للتعديل بصيغة DOCX: عقد خدمات، عرض سعر، فاتورة، و10 رسائل جاهزة.
• مكتبة 100 برومبت عربي للذكاء الاصطناعي (PDF + CSV + JSON).
• 6 قوائم تحقق + تقويم محتوى 30 يوماً.
• دليل بدء سريع + شروط الاستخدام.

التسليم فوري بعد الشراء · تحديثات مجانية · بدون اشتراك.
تنبيه: الملفات أدوات تنظيمية استرشادية وليست استشارة قانونية أو ضريبية.`;

  function isPlaceholder(url) {
    return !url || url.indexOf('REPLACE_WITH') !== -1;
  }
  function checkoutUrl() {
    return [cfg.GUMROAD_URL, cfg.PAYHIP_URL, cfg.SELLA_URL].find(u => !isPlaceholder(u));
  }

  document.querySelectorAll('[data-buy]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const url = checkoutUrl();
      if (url) { window.open(url, '_blank', 'noopener'); return; }
      modal.hidden = false;
    });
  });
  document.querySelectorAll('[data-close]').forEach(el => {
    el.addEventListener('click', () => { modal.hidden = true; });
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') modal.hidden = true; });

  const copyBtn = document.getElementById('copyDesc');
  const status = document.getElementById('copyStatus');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(productDescription);
      status.textContent = 'تم نسخ وصف المنتج — الصقه مباشرة في صفحة منتجك على المنصة ✓';
    } catch (_) {
      status.textContent = 'تعذّر النسخ التلقائي؛ انسخ الوصف من ملف publish/LAUNCH-GUIDE.md';
    }
  });
})();
