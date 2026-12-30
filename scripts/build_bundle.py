# -*- coding: utf-8 -*-
"""Build the free sample assets and the final deliverable ZIP."""
import os, shutil, zipfile, json
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from build_docs import PdfBuilder

# ---- 1. Free sample PDF (genuinely useful, not a teaser with fake content) ----
prompts = json.load(open('product/04-prompts/100-برومبت-عربي-للمستقل.json', encoding='utf-8'))
sample = """# عينة مجانية من منظومة المستقل العربي

هذه عينة حقيقية من الدليل وحاسبة التسعير ومكتبة البرومبتات — جرّبها اليوم على مشروعك الحالي.

## الفصل 1 من الدليل: التسعير الصحيح

### المعادلة الأساسية
السعر = (ساعات العمل × السعر بالساعة) + تكاليف + هامش ربح + ضريبة متوقعة

### خطوات التسعير في 10 دقائق
1. احسب «سعر الساعة الحقيقي»: (مصاريفك الشهرية + راتبك المستهدف) ÷ ساعات قابلة للفوترة (عادة 60–70% من وقتك، لا 100%).
2. قدّر ساعات المشروع بصدق ثم أضف 20% احتياطياً.
3. أضف تكاليف مباشرة (اشتراكات، أدوات، استضافة).
4. أضف هامش ربح 20–30% على الأقل.
5. اعرض 3 باقات: أساسية / احترافية / شاملة. معظم العملاء يختارون الوسطى.

### أخطاء شائعة
- التسعير بالساعة لعمل ثابت القيمة (فضّل التسعير بالمشروع أو بالنتيجة).
- عدم احتساب وقت المراجعات والتعديلات (حدّدها في العقد: تعديلان مجاناً مثلاً).
- خصم عند أول تفاوض (بدل الخصم، قلّل النطاق).

## من العقد: 3 بنود تحميك
1. نطاق العمل بالتفصيل (ما يشمله وما لا يشمله) + مواعيد التسليم المرحلية.
2. الدفعة المقدمة 30–50% قبل البدء، والباقي عند التسليم، مع مهلة سداد واضحة.
3. نقل الملكية الفكرية بعد سداد كامل المقابل فقط، مع تعديلين مجانيين لكل مرحلة.

## 10 برومبتات مجانية من مكتبة الـ100
"""
for p in prompts[:10]:
    sample += f"- {p['prompt']}\n"
sample += """
## هذه عينة فقط
النسخة الكاملة تتضمن: ملف Excel بـ9 أوراق ومعادلات حية + دليل 7 فصول + 4 قوالب DOCX قابلة للتعديل + 10 رسائل جاهزة + 100 برومبت + 6 قوائم تحقق + تقويم محتوى 30 يوماً.

**منظومة المستقل العربي — Freelancer OS**
"""

b = PdfBuilder('site/assets/عينة-مجانية-من-المنظومة.pdf',
               'عينة مجانية — منظومة المستقل العربي',
               'التسعير · بنود العقد · 10 برومبتات جاهزة')
b.from_markdown(sample)
b.save()

# ---- 2. Free sample XLSX (clean single-sheet calculator) ----
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'حاسبة التسعير المجانية'
ws.sheet_view.rightToLeft = True
ws.sheet_view.showGridLines = False
thin = Side(style='thin', color='D8E0EA')
border = Border(left=thin, right=thin, top=thin, bottom=thin)
ws.merge_cells('A1:D1')
ws['A1'] = 'حاسبة التسعير المجانية — منظومة المستقل العربي'
ws['A1'].font = Font(name='Arial', size=14, bold=True, color='FFFFFF')
ws['A1'].fill = PatternFill('solid', fgColor='14213D')
ws['A1'].alignment = Alignment(horizontal='right', vertical='center')
ws.row_dimensions[1].height = 32
rows = [
    ('المدخلات', 'القيمة', 'النتائج', 'القيمة'),
    ('مصاريفك الشهرية', 4500, 'ساعات قابلة للفوترة شهرياً', '=B6*4.33*B7'),
    ('الراتب المستهدف شهرياً', 12000, 'سعر الساعة الأدنى', '=IFERROR((B3+B4)/C3,0)'),
    ('ساعات العمل أسبوعياً', 40, 'ساعات المشروع +20% احتياطي', '=B8*1.2'),
    ('نسبة الوقت القابل للفوترة', 0.65, 'تكلفة العمل قبل الهامش', '=C5*C4+B9'),
    ('ساعات المشروع', 20, 'السعر قبل الضريبة (+25% ربح)', '=C6*1.25'),
    ('تكاليف مباشرة', 300, 'السعر النهائي للعميل', '=C7/0.85'),
]
for ri, row in enumerate(rows, 3):
    for ci, val in enumerate(row, 1):
        c = ws.cell(row=ri, column=ci, value=val)
        c.border = border
        c.alignment = Alignment(horizontal='right' if ci in (1,3) else 'center', vertical='center')
        if ri == 3:
            c.font = Font(name='Arial', bold=True, color='FFFFFF')
            c.fill = PatternFill('solid', fgColor='0F766E')
        else:
            c.font = Font(name='Arial', size=10, bold=(ci in (1,3)))
            if ci == 2:
                c.fill = PatternFill('solid', fgColor='FEF9C3')
                c.number_format = '0%' if ri == 6 else '#,##0'
            if ci == 4:
                c.font = Font(name='Arial', size=11, bold=True, color='0F766E')
                c.number_format = '0.0' if ri in (3,5) else '#,##0'
    ws.row_dimensions[ri].height = 26
for col, w in zip('ABCD', [36, 18, 36, 20]):
    ws.column_dimensions[col].width = w
ws.merge_cells('A11:D11')
ws['A11'] = 'عدّل الخلايا الصفراء فقط. النسخة الكاملة تتضمن 9 أوراق: CRM، مشاريع، فواتير، دخل ومصروفات، مقدّر ضريبة، خطة محتوى ولوحة تحكم.'
ws['A11'].font = Font(name='Arial', size=9, italic=True, color='64748B')
ws['A11'].alignment = Alignment(horizontal='right', wrap_text=True)
ws.row_dimensions[11].height = 30
wb.save('site/assets/عينة-مجانية-حاسبة-التسعير.xlsx')

# ---- 3. Build final ZIP ----
zip_path = 'publish/Freelancer-OS-Arabic.zip'
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
    z.write('product/START-HERE.md', 'Freelancer-OS/ابدأ-من-هنا.txt')
    z.write('product/START-HERE.pdf', 'Freelancer-OS/ابدأ-من-هنا.pdf')
    z.write('product/TERMS.md', 'Freelancer-OS/شروط-الاستخدام.txt')
    for root, dirs, files in os.walk('product'):
        for fn in sorted(files):
            full = os.path.join(root, fn)
            if fn in ('START-HERE.md', 'START-HERE.pdf', 'TERMS.md'):
                continue
            arc = os.path.join('Freelancer-OS', os.path.relpath(full, 'product'))
            z.write(full, arc)
shutil.copy(zip_path, 'site/assets/Freelancer-OS-Arabic.zip')
print('bundle built:', zip_path, os.path.getsize(zip_path), 'bytes')
with zipfile.ZipFile(zip_path) as z:
    for n in z.namelist():
        print(' ', n)
