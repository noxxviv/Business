/**
 * إعدادات المتجر — تُحقن ديناميكياً في النسخة المنشورة.
 * رابط الدفع (Gumroad / Payhip / Sella) يُضبط من لوحة الإدارة داخل الموقع المنشور،
 * ولا يحتاج أي تعديل على الملفات.
 */
window.STORE_CONFIG = {
  API_URL: '', // يُحقن تلقائياً عند النشر على Supabase
  CONTACT_EMAIL: 'hello@example.com',
  CURRENCY_LABEL: '$',
  PRICES: { basic: 19, pro: 39, full: 69 }
};
