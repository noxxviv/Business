# سجل النشر وبيانات الوصول

**تاريخ النشر:** 30 ديسمبر 2026

## الروابط العامة النهائية (Supabase Edge Function)
- **المتجر / صفحة البيع:** https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/freelancer-os
- **لوحة الإدارة:** https://ncgpyqstrnyljthfawbs.supabase.co/functions/v1/freelancer-os?page=admin
  - رمز الإدارة: أُرسل للمالك في المحادثة الخاصة فقط (لا يُخزَّن في المستودع العام)
  - من اللوحة: ضبط رابط الدفع (Gumroad/Payhip/Sella) بضغطة واحدة، وعرض كل الطلبات المسجلة.
- **نموذج الطلبات:** يعمل الآن بدون رابط دفع — الزائر يدخل الاسم والبريد والباقة، ويُحفظ الطلب تلقائياً في قاعدة البيانات (`fos_orders`).
- **إعدادات الدفع:** جدول `fos_settings` بمفتاح `payment_url` (فارغ حالياً = وضع نموذج الطلبات).
- **ملفات المتجر:** تُقدَّم من مستودع GitHub العام عند commit `be536fd...` (رابط مباشر لكل ملف)، وحزمة المنتج المدفوعة **غير** منشورة علناً (المجلد والملف على Drive أصبحا خاصين؛ العينات المجانية فقط عامة).

## ما تم نشره فعلياً

### 1) معاينة مباشرة لصفحة البيع (Live Preview)
- الخادم المحلي يعمل على `0.0.0.0:8000` ويعرض `site/` — متاح عبر رابط المعاينة الحي في واجهة Arena.
- التحقق: جميع المسارات (HTML/CSS/JS/الصورة/الحزمة/العينات) استجابت `HTTP 200`.

### 2) نشر الملفات على Google Drive (عام برابط المشاركة)
| الملف | الرابط |
|---|---|
| المجلد الكامل | https://drive.google.com/drive/folders/1W6oyYoFFl1EkFmuoeDast_WMV2xcDSWW |
| حزمة المنتج `Freelancer-OS-Arabic.zip` | https://drive.google.com/file/d/18l7zkXM2LneeyfWyMUjQ62RsOaVTn6kT/view?usp=drivesdk |
| عينة الدليل + 10 برومبتات (PDF) | https://drive.google.com/file/d/1vVvg8jrNYe7eORkEVCKM6E20T-_jxuwT/view?usp=drivesdk |
| حاسبة التسعير المجانية (XLSX) | https://docs.google.com/spreadsheets/d/10AnQqI6i0-3sQXQAtwlYz6_lPPTyD7Gy/view |
| دليل النشر | https://docs.google.com/document/d/14gcg-6jklaD6QImTgBJNgHdCjpI8JyYU/view |

جميع الروابط مفعّلة بصلاحية «أي شخص لديه الرابط → قارئ»، بدون تعديل.

### 3) ما لم أنشره وأسبابه
- **منصة الدفع (Gumroad / Payhip / Sella):** تتطلب حسابك وربط وسيلة استلام أموال، وهو ما يُعدّ بيانات مالية حساسة لم تُقدّمها. لم أنشئ حساباً أو أدخل بيانات دفع بالنيابة عنك.
- **GitHub Pages / استضافة دائمة لصفحة البيع:** صلاحية التوكن الحالي لا تسمح بإنشاء مستودع جديد (`Resource not accessible by integration`). لذلك صفحة البيع جاهزة بالكامل وتعمل محلياً، ورفعها إلى أي استضافة ثابتة (Netlify / Vercel / GitHub Pages / Cloudflare Pages) يتم بسحب مجلد `site/` دون أي تعديل.

## الخطوة الوحيدة المتبقية لبدء البيع
المتجر ونموذج الطلبات يعملان الآن. لاستلام المدفوعات آلياً:
1. أنشئ منتجاً رقمياً على Gumroad/Payhip/Sella برفع `Freelancer-OS-Arabic.zip` بسعر $39 (التفاصيل في `publish/LAUNCH-GUIDE.md`).
2. الصق رابط المنتج في لوحة الإدارة أعلاه (حقل «رابط الدفع») — تتحول كل أزرار الشراء فوراً إلى الرابط، دون تعديل أي ملف.
أو اتركه فارغاً واستمر باستقبال الطلبات يدوياً وتسليم الملف عبر Drive للمدفوع.

## ملفات التسليم الأساسية في المستودع
- `publish/Freelancer-OS-Arabic.zip` — الحزمة الكاملة الجاهزة للبيع (21 ملفاً)
- `site/` — صفحة البيع العربية الكاملة + عينتان مجانيتان للتحميل
- `product/` — الملفات المصدرية والمخرجات مفصولة حسب المكوّن
- `research/MARKET-RESEARCH.md` — تبرير الفكرة وبحث السوق
- `scripts/verify.py` — اختبار آلي لسلامة كل الملفات (اجتاز 32 فحصاً)
