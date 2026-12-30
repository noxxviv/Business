/**
 * إعدادات المتجر.
 * الصفحة تُقدَّم كملفات ثابتة (رابط الانتقال المباشر في TASKS.md)،
 * بينما واجهة الطلبات والإعدادات تبقى على Supabase Edge Function.
 * رابط الدفع (Gumroad / Payhip / Sella) يُضبط من لوحة الإدارة،
 * ولا يحتاج أي تعديل على الملفات.
 */
window.STORE_CONFIG = {
  API_URL: 'https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/freelancer-os',
  CONTACT_EMAIL: 'ilyasshwqy@gmail.com',
  CURRENCY_LABEL: '$',
  PRICES: { basic: 19, pro: 39, full: 69 }
};
