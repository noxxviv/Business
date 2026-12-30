/**
 * إعدادات المتجر — LINE TO EDIT = ONE STEP TO LAUNCH
 * بعد إنشاء منتجك على Gumroad (أو Payhip / Sella) برفع ملف:
 *   site/assets/Freelancer-OS-Arabic.zip
 * ضع رابط الدفع في GUMROAD_URL أسفلها، واحفظ الملف. الموقع جاهز فوراً.
 */
window.STORE_CONFIG = {
  // استبدل هذا النص برابط منتجك الحقيقي على Gumroad / Payhip / Sella
  GUMROAD_URL: 'REPLACE_WITH_YOUR_GUMROAD_PRODUCT_URL',
  PAYHIP_URL: 'REPLACE_WITH_YOUR_PAYHIP_PRODUCT_URL',
  SELLA_URL: 'REPLACE_WITH_YOUR_SELLA_PRODUCT_URL',

  // بريد التواصل (يُستخدم في رابط التواصل أسفل الصفحة)
  CONTACT_EMAIL: 'hello@example.com',

  // عملة العرض (للعرض فقط؛ تُحدَّد فعلياً في منصة الدفع)
  CURRENCY_LABEL: '$',
  PRICES: { basic: 19, pro: 39, full: 69 }
};
