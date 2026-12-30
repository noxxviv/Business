# -*- coding: utf-8 -*-
"""Build the main Arabic freelancer operations workbook with live formulas."""
from datetime import date
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.worksheet.table import Table, TableStyleInfo

NAVY = "14213D"
TEAL = "0F766E"
GOLD = "C99700"
LIGHT = "F1F5F9"
WHITE = "FFFFFF"
BORDER_COLOR = "D8E0EA"
RED_BG = "FEE2E2"
GREEN_BG = "DCFCE7"
AMBER_BG = "FEF3C7"

FONT_NAME = "Arial"
thin = Side(style="thin", color=BORDER_COLOR)
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)

wb = openpyxl.Workbook()
wb.remove(wb.active)


def setup(ws, title, subtitle="", widths=None, freeze="A5", tab=TEAL):
    ws.sheet_view.rightToLeft = True
    ws.sheet_properties.tabColor = tab
    ws.sheet_view.showGridLines = False
    ws.merge_cells("A1:J1")
    c = ws["A1"]
    c.value = title
    c.font = Font(name=FONT_NAME, size=16, bold=True, color=WHITE)
    c.fill = PatternFill("solid", fgColor=NAVY)
    c.alignment = Alignment(horizontal="right", vertical="center", indent=1)
    ws.row_dimensions[1].height = 36
    ws.merge_cells("A2:J2")
    c2 = ws["A2"]
    c2.value = subtitle
    c2.font = Font(name=FONT_NAME, size=10, color="475569")
    c2.alignment = Alignment(horizontal="right", vertical="center", indent=1)
    ws.row_dimensions[2].height = 22
    ws.freeze_panes = freeze
    if widths:
        for i, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(i)].width = w


def header_row(ws, row, headers, fill=TEAL):
    for i, h in enumerate(headers, 1):
        c = ws.cell(row=row, column=i, value=h)
        c.font = Font(name=FONT_NAME, size=10, bold=True, color=WHITE)
        c.fill = PatternFill("solid", fgColor=fill)
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = BORDER
    ws.row_dimensions[row].height = 30


def style_data(ws, start, end, ncols, zebra=True, num_formats=None):
    for r in range(start, end + 1):
        for col in range(1, ncols + 1):
            c = ws.cell(row=r, column=col)
            c.font = Font(name=FONT_NAME, size=10, color="1E293B")
            c.border = BORDER
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            if zebra and (r - start) % 2 == 1:
                c.fill = PatternFill("solid", fgColor=LIGHT)
            if num_formats and col in num_formats:
                c.number_format = num_formats[col]
        ws.row_dimensions[r].height = 24


def add_dropdown(ws, col_letter, start, end, options):
    dv = DataValidation(type="list", formula1='"' + ",".join(options) + '"', allow_blank=True)
    dv.error = "اختر قيمة من القائمة"
    dv.errorTitle = "قيمة غير صالحة"
    ws.add_data_validation(dv)
    dv.add(f"{col_letter}{start}:{col_letter}{end}")


# ---------------------------------------------------------------- 1. Dashboard
ws = wb.create_sheet("لوحة التحكم")
setup(ws, "منظومة المستقل العربي — لوحة التحكم",
      "كل الأرقام تُحدَّث تلقائياً من الأوراق الأخرى · ابدأ بتعبئة الخلايا الصفراء في «حاسبة التسعير» و«سجل الفواتير»",
      [26, 22, 26, 22, 26, 22], freeze="A4", tab=NAVY)
header_row(ws, 4, ["المؤشر", "القيمة", "المؤشر", "القيمة", "المؤشر", "القيمة"], fill=NAVY)
kpis = [
    ("إجمالي الدخل المحصّل", "=SUMIF('الدخل والمصروفات'!B6:B200,\"دخل\",'الدخل والمصروفات'!F6:F200)", "#,##0",
     "إجمالي المصروفات", "=SUMIF('الدخل والمصروفات'!B6:B200,\"مصروف\",'الدخل والمصروفات'!F6:F200)", "#,##0",
     "صافي الدخل", "=B5-D5", "#,##0"),
    ("فواتير مُرسلة (غير مدفوعة)", "=COUNTIF('سجل الفواتير'!I6:I200,\"مُرسلة\")", "0",
     "فواتير متأخرة", "=COUNTIF('سجل الفواتير'!I6:I200,\"متأخرة\")", "0",
     "قيمة الفواتير المتأخرة", "=SUMIF('سجل الفواتير'!I6:I200,\"متأخرة\",'سجل الفواتير'!G6:G200)", "#,##0"),
    ("عملاء نشطون", "=COUNTIF('إدارة العملاء CRM'!F6:F200,\"نشط\")", "0",
     "مشاريع قيد التنفيذ", "=COUNTIF('إدارة المشاريع'!G6:G200,\"قيد التنفيذ\")", "0",
     "نسبة تحصيل الفواتير", "=IFERROR(COUNTIF('سجل الفواتير'!I6:I200,\"مدفوعة\")/COUNTA('سجل الفواتير'!A6:A200),0)", "0%"),
    ("الهدف الشهري للدخل", 15000, "#,##0",
     "نسبة تحقيق الهدف", "=IFERROR(B5/B8,0)", "0%",
     "المخصص الضريبي الحالي", "='مقدّر الضريبة'!B6", "#,##0"),
]
for i, row in enumerate(kpis, 5):
    for j, val in enumerate(row):
        c = ws.cell(row=i, column=j+1, value=val)
        c.border = BORDER
        c.fill = PatternFill("solid", fgColor=LIGHT if j % 2 == 0 else WHITE)
        if j % 2 == 0:
            c.font = Font(name=FONT_NAME, size=10, bold=True, color=NAVY)
            c.alignment = Alignment(horizontal="right", vertical="center", indent=1)
        else:
            c.font = Font(name=FONT_NAME, size=14, bold=True, color=TEAL)
            c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[i].height = 34
for r, fmts in [(5, [("B","#,##0"),("D","#,##0"),("F","#,##0")]),
                (6, [("B","0"),("D","0"),("F","#,##0")]),
                (7, [("B","0"),("D","0"),("F","0%")]),
                (8, [("B","#,##0"),("D","0%"),("F","#,##0")])]:
    for col, fmt in fmts:
        ws[f"{col}{r}"].number_format = fmt

ws.merge_cells("A10:F10")
c = ws["A10"]
c.value = "ابدأ هنا: 1) حاسبة التسعير  2) إدارة العملاء CRM  3) إدارة المشاريع  4) سجل الفواتير  5) الدخل والمصروفات  6) مقدّر الضريبة  7) خطة المحتوى"
c.font = Font(name=FONT_NAME, size=10, bold=True, color=NAVY)
c.fill = PatternFill("solid", fgColor=AMBER_BG)
c.alignment = Alignment(horizontal="right", vertical="center", indent=1)
ws.row_dimensions[10].height = 28

ws.merge_cells("A12:F12")
ws["A12"] = "تنبيه: الأرقام التوضيحية في الأوراق ما هي إلا أمثلة — استبدلها ببياناتك الحقيقية. هذه الأداة تنظيمية وليست استشارة ضريبية أو قانونية."
ws["A12"].font = Font(name=FONT_NAME, size=9, italic=True, color="64748B")
ws["A12"].alignment = Alignment(horizontal="right")

# ---------------------------------------------------------------- 2. Pricing calculator
ws = wb.create_sheet("حاسبة التسعير")
setup(ws, "حاسبة التسعير — احسب سعرك بثقة",
      "عدّل الخلايا الصفراء فقط، وستُحسب النتائج تلقائياً في الجانب الأيسر",
      [38, 22, 6, 42, 24], freeze="A5", tab=GOLD)
header_row(ws, 4, ["المدخلات (عدّلها)", "القيمة", "", "النتائج التلقائية", "القيمة"], fill=GOLD)
inputs = [
    ("مصاريفك الشهرية الأساسية (إيجار، أدوات، اشتراكات)", 4500),
    ("الراتب/الصافي المستهدف شهرياً", 12000),
    ("عدد ساعات العمل أسبوعياً", 40),
    ("نسبة الوقت القابل للفوترة (0.60 إلى 0.75)", 0.65),
    ("ساعات تنفيذ المشروع المقدّرة (قبل الاحتياطي)", 20),
    ("تكاليف مباشرة للمشروع (أدوات، استضافة…)", 300),
    ("هامش الربح المطلوب (نسبة عشرية، مثلاً 0.25)", 0.25),
    ("نسبة الضريبة/الاحتجاز المتوقعة (مثلاً 0.15)", 0.15),
]
for i, (label, val) in enumerate(inputs, 5):
    ws.cell(row=i, column=1, value=label).font = Font(name=FONT_NAME, size=10, bold=True, color=NAVY)
    c = ws.cell(row=i, column=2, value=val)
    c.fill = PatternFill("solid", fgColor="FEF9C3")
    c.font = Font(name=FONT_NAME, size=11, bold=True, color="854D0E")
    c.number_format = "0%" if i in (8, 10, 11, 12) else "#,##0"
    for col in (1, 2):
        ws.cell(row=i, column=col).border = BORDER
        ws.cell(row=i, column=col).alignment = Alignment(horizontal="right" if col == 1 else "center", vertical="center")
    ws.row_dimensions[i].height = 26

results = [
    ("ساعات قابلة للفوترة شهرياً", "=B7*4.33*B8", "0.0"),
    ("سعر الساعة الأدنى (نقطة التعادل + الهدف)", "=IFERROR((B5+B6)/B13,0)", "#,##0"),
    ("ساعات المشروع مع احتياطي 20%", "=B9*1.2", "0.0"),
    ("تكلفة العمل + التكاليف المباشرة", "=(B13_placeholder)", "#,##0"),
]
# write clean explicit formulas
res = [
    ("ساعات قابلة للفوترة شهرياً", "=B7*4.33*B8", "0.0"),
    ("سعر الساعة الأدنى (تغطية المصاريف + الهدف)", "=IFERROR((B5+B6)/B13,0)", "#,##0"),
    ("ساعات المشروع مع احتياطي 20%", "=B9*1.2", "0.0"),
    ("تكلفة العمل قبل الهامش", "=B15*B14+B10", "#,##0"),
    ("السعر المقترح قبل الضريبة (بما فيه الربح)", "=B16*(1+B11)", "#,##0"),
    ("السعر النهائي للعميل (شامل الاحتجاز/الضريبة)", "=IFERROR(B17/(1-B12),0)", "#,##0"),
    ("السعر بالساعة الفعلي بعد الاحتجاز", "=IFERROR(B18/B15,0)", "#,##0"),
]
for i, (label, formula, fmt) in enumerate(res, 13):
    ws.cell(row=i, column=4, value=label).font = Font(name=FONT_NAME, size=10, bold=True, color=NAVY)
    c = ws.cell(row=i, column=5, value=formula)
    c.font = Font(name=FONT_NAME, size=12, bold=True, color=TEAL)
    c.number_format = fmt
    for col in (4, 5):
        ws.cell(row=i, column=col).border = BORDER
        ws.cell(row=i, column=col).alignment = Alignment(horizontal="right" if col == 4 else "center", vertical="center")
    ws.row_dimensions[i].height = 28

ws.merge_cells("A21:E21")
ws["A21"] = "باقات العرض المقترحة (تُبنى تلقائياً من السعر النهائي)"
ws["A21"].font = Font(name=FONT_NAME, size=11, bold=True, color=WHITE)
ws["A21"].fill = PatternFill("solid", fgColor=NAVY)
ws["A21"].alignment = Alignment(horizontal="right", vertical="center", indent=1)
header_row(ws, 22, ["الباقة", "السعر", "النطاق المقترح", "التعديلات", "الملاحظة"], fill=TEAL)
tiers = [
    ("أساسية", "=ROUND(E18*0.75,-1)", "المخرج الأساسي فقط", "تعديل واحد", "للميزانيات المحدودة"),
    ("احترافية (موصى بها)", "=E18", "المخرج الكامل + تسليم مرحلي", "تعديلان", "الخيار الأكثر اختياراً"),
    ("شاملة", "=ROUND(E18*1.45,-1)", "المخرج الكامل + دعم شهر", "3 تعديلات + دعم", "للعملاء ذوي الأولوية"),
]
for i, row in enumerate(tiers, 23):
    for j, v in enumerate(row, 1):
        c = ws.cell(row=i, column=j, value=v)
        c.border = BORDER
        c.font = Font(name=FONT_NAME, size=10, bold=(i == 24), color=NAVY)
        c.alignment = Alignment(horizontal="center", vertical="center")
        if j == 2:
            c.number_format = "#,##0"
            c.font = Font(name=FONT_NAME, size=11, bold=True, color=TEAL)
        if i == 24:
            c.fill = PatternFill("solid", fgColor="ECFDF5")
    ws.row_dimensions[i].height = 26

# ---------------------------------------------------------------- 3. CRM
ws = wb.create_sheet("إدارة العملاء CRM")
setup(ws, "إدارة العملاء (CRM)", "سجّل كل عميل وخطوتك التالية — راجعها كل اثنين لمدة 15 دقيقة",
      [8, 22, 22, 20, 16, 14, 15, 14, 26, 14, 24], freeze="A6", tab=TEAL)
header_row(ws, 5, ["#", "اسم العميل", "الشركة", "الخدمة", "المصدر", "الحالة", "قيمة المشروع", "آخر تواصل", "الخطوة التالية", "الموعد التالي", "ملاحظات"])
crm = [
    (1, "خالد العتيبي", "نواة للتجارة", "هوية بصرية", "LinkedIn", "نشط", 4500, date(2026,12,22), "تسليم النسخة النهائية", date(2026,12,31), "عميل ممتاز، يرد سريعاً"),
    (2, "سارة المنصور", "مقهى رحيق", "تصميم منيو", "توصية", "عرض مرسل", 1200, date(2026,12,26), "متابعة العرض بعد 3 أيام", date(2026,12,30), "تحتاج نسخة طلبات خارجية"),
    (3, "شركة مدار", "مدار التقنية", "تطوير صفحة هبوط", "منصة عمل حر", "مكتمل", 6800, date(2026,12,15), "طلب شهادة تقييم", date(2027,1,5), "فاتورة مدفوعة بالكامل"),
    (4, "يوسف الحسن", "متجر برّد", "إدارة محتوى", "إنستغرام", "استفسار", None, date(2026,12,28), "إرسال 3 أفكار أولية", date(2027,1,2), "ميزانية غير محددة بعد"),
]
for i, row in enumerate(crm, 6):
    for j, v in enumerate(row, 1):
        ws.cell(row=i, column=j, value=v)
style_data(ws, 6, 9, 11, num_formats={1: "0", 7: "#,##0", 8: "yyyy-mm-dd", 10: "yyyy-mm-dd"})
add_dropdown(ws, "F", 6, 200, ["استفسار", "عرض مرسل", "نشط", "مكتمل", "متوقف"])
ws.conditional_formatting.add("F6:F200", CellIsRule(operator="equal", formula=['"نشط"'], fill=PatternFill("solid", fgColor=GREEN_BG)))
ws.conditional_formatting.add("F6:F200", CellIsRule(operator="equal", formula=['"متوقف"'], fill=PatternFill("solid", fgColor=RED_BG)))

# ---------------------------------------------------------------- 4. Projects
ws = wb.create_sheet("إدارة المشاريع")
setup(ws, "إدارة المشاريع والمراحل", "تتبّع التسليم ونسبة الإنجاز لكل مشروع",
      [8, 26, 20, 16, 14, 14, 14, 14, 30, 24], freeze="A6", tab=TEAL)
header_row(ws, 5, ["#", "المشروع", "العميل", "المرحلة الحالية", "تاريخ البدء", "موعد التسليم", "الحالة", "نسبة الإنجاز", "المخرجات", "ملاحظات"])
projects = [
    (1, "إعادة تصميم الهوية", "خالد العتيبي", "المراجعة الثانية", date(2026,12,10), date(2026,12,31), "قيد التنفيذ", 0.75, "شعار، دليل ألوان، بطاقات", "تعديلان مجانيان"),
    (2, "تصميم منيو موسمي", "سارة المنصور", "لم يبدأ", None, date(2027,1,12), "بانتظار الدفعة", 0.0, "منيو مطبوع + رقمي", "ننتظر توقيع العقد"),
    (3, "صفحة هبوط منتج", "شركة مدار", "مكتمل", date(2026,11,20), date(2026,12,14), "مكتمل", 1.0, "صفحة متجاوبة + نموذج", "تم التسليم والدفع"),
]
for i, row in enumerate(projects, 6):
    for j, v in enumerate(row, 1):
        ws.cell(row=i, column=j, value=v)
style_data(ws, 6, 8, 10, num_formats={1:"0", 4:"yyyy-mm-dd", 5:"yyyy-mm-dd", 7:"0%"})
add_dropdown(ws, "G", 6, 200, ["لم يبدأ", "قيد التنفيذ", "بانتظار الدفعة", "بانتظار العميل", "مكتمل", "متوقف"])
ws.conditional_formatting.add("G6:G200", CellIsRule(operator="equal", formula=['"مكتمل"'], fill=PatternFill("solid", fgColor=GREEN_BG)))
ws.conditional_formatting.add("G6:G200", CellIsRule(operator="equal", formula=['"متوقف"'], fill=PatternFill("solid", fgColor=RED_BG)))

# ---------------------------------------------------------------- 5. Invoices
ws = wb.create_sheet("سجل الفواتير")
setup(ws, "سجل الفواتير والتحصيل", "راقب المستحق والمتأخر — حوّل حالة الفاتورة إلى «مدفوعة» فور استلام المبلغ",
      [15, 20, 24, 14, 14, 12, 14, 14, 14, 14, 12, 14], freeze="A6", tab=TEAL)
header_row(ws, 5, ["رقم الفاتورة", "العميل", "المشروع", "تاريخ الإصدار", "المبلغ قبل الضريبة", "الضريبة %", "الإجمالي", "تاريخ الاستحقاق", "الحالة", "تاريخ الدفع", "أيام التأخير", "المتبقي"])
invoices = [
    ("INV-2026-014", "خالد العتيبي", "دفعة أولى — هوية بصرية", date(2026,12,10), 2250, 0.0, "=E6*(1+F6)", date(2026,12,24), "مدفوعة", date(2026,12,18)),
    ("INV-2026-015", "شركة مدار", "صفحة هبوط — دفعة أخيرة", date(2026,12,14), 3400, 0.0, "=E7*(1+F7)", date(2026,12,28), "مدفوعة", date(2026,12,20)),
    ("INV-2026-016", "خالد العتيبي", "دفعة ثانية — هوية بصرية", date(2026,12,20), 2250, 0.0, "=E8*(1+F8)", date(2027,1,3), "مُرسلة", None),
    ("INV-2026-017", "مؤسسة أفق", "تقرير تحليل منافسين", date(2026,11,25), 1800, 0.15, "=E9*(1+F9)", date(2026,12,9), "متأخرة", None),
]
for i, row in enumerate(invoices, 6):
    for j, v in enumerate(row, 1):
        ws.cell(row=i, column=j, value=v)
    ws.cell(row=i, column=11, value=f'=IF(OR(I{i}="مدفوعة",H{i}=""),0,MAX(0,TODAY()-H{i}))')
    ws.cell(row=i, column=12, value=f'=IF(I{i}="مدفوعة",0,G{i})')
style_data(ws, 6, 9, 12, num_formats={5:"#,##0", 6:"0%", 7:"#,##0", 4:"yyyy-mm-dd", 8:"yyyy-mm-dd", 10:"yyyy-mm-dd", 11:"0", 12:"#,##0"})
add_dropdown(ws, "I", 6, 200, ["مسودة", "مُرسلة", "مدفوعة", "متأخرة", "ملغاة"])
ws.conditional_formatting.add("I6:I200", CellIsRule(operator="equal", formula=['"مدفوعة"'], fill=PatternFill("solid", fgColor=GREEN_BG)))
ws.conditional_formatting.add("I6:I200", CellIsRule(operator="equal", formula=['"متأخرة"'], fill=PatternFill("solid", fgColor=RED_BG)))
ws.conditional_formatting.add("I6:I200", CellIsRule(operator="equal", formula=['"مُرسلة"'], fill=PatternFill("solid", fgColor=AMBER_BG)))

# ---------------------------------------------------------------- 6. Income & Expenses
ws = wb.create_sheet("الدخل والمصروفات")
setup(ws, "الدخل والمصروفات", "سجّل كل حركة مالية — تُغذّي لوحة التحكم ومقدّر الضريبة تلقائياً",
      [14, 12, 20, 30, 22, 14, 18, 28], freeze="A6", tab=TEAL)
header_row(ws, 5, ["التاريخ", "النوع", "الفئة", "الوصف", "العميل / المورد", "المبلغ", "طريقة الدفع", "ملاحظات"])
ledger = [
    (date(2026,12,3), "دخل", "مشروع", "دفعة أولى — صفحة هبوط", "شركة مدار", 3400, "تحويل بنكي", "INV-2026-013"),
    (date(2026,12,18), "دخل", "مشروع", "دفعة أولى — هوية بصرية", "خالد العتيبي", 2250, "تحويل بنكي", "INV-2026-014"),
    (date(2026,12,20), "دخل", "مشروع", "دفعة أخيرة — صفحة هبوط", "شركة مدار", 3400, "تحويل بنكي", "INV-2026-015"),
    (date(2026,12,5), "مصروف", "اشتراكات", "أدوات تصميم واستضافة", "مورد أدوات", 340, "بطاقة", "شهري"),
    (date(2026,12,12), "مصروف", "تسويق", "إعلان تجريبي LinkedIn", "LinkedIn", 250, "بطاقة", ""),
]
for i, row in enumerate(ledger, 6):
    for j, v in enumerate(row, 1):
        ws.cell(row=i, column=j, value=v)
style_data(ws, 6, 10, 8, num_formats={1:"yyyy-mm-dd", 6:"#,##0"})
add_dropdown(ws, "B", 6, 200, ["دخل", "مصروف"])
add_dropdown(ws, "C", 6, 200, ["مشروع", "استشارة", "منتج رقمي", "اشتراكات", "أدوات", "تسويق", "مصاريف تشغيل", "ضرائب", "أخرى"])
ws.conditional_formatting.add("B6:B200", CellIsRule(operator="equal", formula=['"دخل"'], fill=PatternFill("solid", fgColor=GREEN_BG)))
ws.conditional_formatting.add("B6:B200", CellIsRule(operator="equal", formula=['"مصروف"'], fill=PatternFill("solid", fgColor=RED_BG)))

# ---------------------------------------------------------------- 7. Tax estimator
ws = wb.create_sheet("مقدّر الضريبة")
setup(ws, "مقدّر الادخار والضريبة", "خصّص من كل دفعة فور وصولها — تجنّب المفاجآت في نهاية السنة",
      [42, 22, 42, 22], freeze="A5", tab=GOLD)
header_row(ws, 4, ["البند", "القيمة", "البند", "القيمة"], fill=GOLD)
tax_rows = [
    ("نسبة الادخار من كل دخل (عدّلها)", 0.20, "إجمالي الدخل المحصّل", "=SUMIF('الدخل والمصروفات'!B6:B200,\"دخل\",'الدخل والمصروفات'!F6:F200)"),
    ("المخصص الواجب ادخاره", "=B5*D5", "إجمالي المصروفات المسجّلة", "=SUMIF('الدخل والمصروفات'!B6:B200,\"مصروف\",'الدخل والمصروفات'!F6:F200)"),
    ("المبلغ المخصّص فعلياً (أدخله يدوياً)", 0, "صافي الدخل قبل الادخار", "=D5-D6"),
    ("الفرق بين الواجب والفعلي", "=B6-B7", "نسبة الادخار الفعلية من الدخل", "=IFERROR(B7/D5,0)"),
    ("التوصية", "=IF(B8>0,\"أضف \"&TEXT(B8,\"#,##0\")&\" إلى حساب الادخار\",\"أنت ملتزم بالخطة ✓\")", "", ""),
]
for i, row in enumerate(tax_rows, 5):
    for j, v in enumerate(row, 1):
        if v == "":
            continue
        c = ws.cell(row=i, column=j, value=v)
        c.border = BORDER
        if j in (1, 3):
            c.font = Font(name=FONT_NAME, size=10, bold=True, color=NAVY)
            c.alignment = Alignment(horizontal="right", vertical="center", indent=1)
            c.fill = PatternFill("solid", fgColor=LIGHT)
        else:
            c.font = Font(name=FONT_NAME, size=11, bold=True, color=TEAL)
            c.alignment = Alignment(horizontal="center", vertical="center")
            c.number_format = "0%" if (i == 5 and j == 2) or (i == 8 and j == 4) else "#,##0"
            if (i == 5 and j == 2) or (i == 7 and j == 2):
                c.fill = PatternFill("solid", fgColor="FEF9C3")
    ws.row_dimensions[i].height = 28
ws["B9"].number_format = "General"
ws.merge_cells("A11:D11")
ws["A11"] = "تنبيه مهم: هذه أداة تقدير وادخار شخصية، وليست حساباً ضريبياً رسمياً. راجع محاسباً معتمداً في بلدك لمعرفة التزاماتك (ضريبة القيمة المضافة / الزكاة / الفوترة الإلكترونية)."
ws["A11"].font = Font(name=FONT_NAME, size=9, italic=True, color="9A3412")
ws["A11"].alignment = Alignment(horizontal="right", wrap_text=True)
ws.row_dimensions[11].height = 34

# ---------------------------------------------------------------- 8. Content calendar
ws = wb.create_sheet("خطة المحتوى")
setup(ws, "خطة المحتوى الأسبوعية", "ساعتان أسبوعياً تكفيان لبناء حضور مهني مستمر",
      [10, 18, 40, 30, 14, 32, 26], freeze="A6", tab=TEAL)
header_row(ws, 5, ["الأسبوع", "المنصة", "فكرة المنشور", "الزاوية / الهدف", "الحالة", "الرابط", "ملاحظات"])
content = [
    (1, "LinkedIn", "«لماذا لا أسعّر بالساعة»", "تعليم + تموضع", "منشور", "", "ابدأ بقصة عميل"),
    (1, "LinkedIn", "قبل/بعد: عرض سعر أُعيد صياغته", "إثبات خبرة", "مسودة", "", "بدون بيانات سرية"),
    (2, "إنستغرام", "3 بنود في العقد تحميك", "قيمة سريعة", "مجدول", "", "كاروسيل 5 شرائح"),
    (2, "LinkedIn", "دراسة حالة: مشكلة تأخير الدفع", "قصة + نتيجة", "فكرة", "", ""),
]
for i, row in enumerate(content, 6):
    for j, v in enumerate(row, 1):
        ws.cell(row=i, column=j, value=v)
style_data(ws, 6, 9, 7)
add_dropdown(ws, "E", 6, 200, ["فكرة", "مسودة", "مجدول", "منشور", "مؤرشف"])

# ---------------------------------------------------------------- 9. Guide
ws = wb.create_sheet("دليل الاستخدام")
setup(ws, "دليل الاستخدام السريع", "خمس دقائق تكفي للبدء",
      [12, 34, 80], freeze="A5", tab=NAVY)
header_row(ws, 4, ["الخطوة", "الورقة", "ماذا تفعل؟"], fill=NAVY)
steps = [
    (1, "حاسبة التسعير", "عدّل الخلايا الصفراء بمصاريفك وهدفك وساعات مشروعك، ثم انسخ السعر النهائي إلى عروضك."),
    (2, "إدارة العملاء CRM", "أضف عملاءك الحاليين وحدّد «الخطوة التالية» لكل عميل. لا تترك عميلاً بلا خطوة تالية."),
    (3, "إدارة المشاريع", "سجّل المراحل ومواعيد التسليم ونسبة الإنجاز، وراجعها كل اثنين."),
    (4, "سجل الفواتير", "أنشئ فاتورة لكل تسليم، وحدّث الحالة إلى «مدفوعة» فور وصول المبلغ. أيام التأخير تُحسب تلقائياً."),
    (5, "الدخل والمصروفات", "سجّل كل دفعة وكل مصروف في يومه. هذا هو مصدر أرقام لوحة التحكم ومقدّر الضريبة."),
    (6, "مقدّر الضريبة", "حدّد نسبة الادخار (20% افتراضياً) وسجّل ما ادّخرته فعلياً، ثم راجع الفرق شهرياً."),
    (7, "خطة المحتوى", "خطّط منشورين أسبوعياً فقط، واستخدم مكتبة البرومبتات المرفقة لتسريع الكتابة."),
    (8, "لوحة التحكم", "افتحها كل اثنين لمدة 5 دقائق: دخلك، مصروفك، فواتيرك المتأخرة، ونسبة تحقيق هدفك."),
]
for i, row in enumerate(steps, 5):
    for j, v in enumerate(row, 1):
        c = ws.cell(row=i, column=j, value=v)
        c.border = BORDER
        c.font = Font(name=FONT_NAME, size=10, bold=(j <= 2), color=NAVY)
        c.alignment = Alignment(horizontal="center" if j == 1 else "right", vertical="center", wrap_text=True)
        if i % 2 == 0:
            c.fill = PatternFill("solid", fgColor=LIGHT)
    ws.row_dimensions[i].height = 36

ws.merge_cells("A14:C14")
ws["A14"] = "نصيحة: احفظ نسخة احتياطية من الملف أول كل شهر (File → Save a copy). يعمل على Excel وGoogle Sheets وLibreOffice."
ws["A14"].font = Font(name=FONT_NAME, size=10, bold=True, color=TEAL)
ws["A14"].alignment = Alignment(horizontal="right", wrap_text=True)
ws.row_dimensions[14].height = 30

out = "product/02-excel/منظومة-المستقل-العربي.xlsx"
wb.save(out)
print("saved", out, "sheets:", wb.sheetnames)
