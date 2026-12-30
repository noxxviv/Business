# -*- coding: utf-8 -*-
"""End-to-end verification of the deliverable."""
import json, os, zipfile, re
import openpyxl
import pypdfium2 as pdfium
from docx import Document

errors = []
def check(cond, msg):
    print(('OK  ' if cond else 'FAIL') + ' — ' + msg)
    if not cond: errors.append(msg)

# ZIP
z = zipfile.ZipFile('publish/Freelancer-OS-Arabic.zip')
names = z.namelist()
check(z.testzip() is None, 'ZIP integrity')
check(len(names) >= 20, f'ZIP has {len(names)} files')
check('Freelancer-OS/02-excel/منظومة-المستقل-العربي.xlsx' in names, 'Excel in ZIP')
check('Freelancer-OS/ابدأ-من-هنا.pdf' in names, 'Start-here PDF in ZIP')
check('Freelancer-OS/شروط-الاستخدام.txt' in names, 'Terms in ZIP')

# Excel formulas
wb = openpyxl.load_workbook('product/02-excel/منظومة-المستقل-العربي.xlsx')
check(len(wb.sheetnames) == 9, f'Excel has {len(wb.sheetnames)} sheets')
check(all(ws.sheet_view.rightToLeft for ws in wb), 'All sheets RTL')
formulas = [c.value for ws in wb for row in ws for c in row
            if isinstance(c.value, str) and c.value.startswith('=')]
check(len(formulas) >= 25, f'Excel has {len(formulas)} live formulas')
check(wb['حاسبة التسعير']['E18'].value.startswith('=IFERROR'), 'Pricing formula present')
check(wb['سجل الفواتير']['K6'].value.startswith('=IF'), 'Invoice overdue formula present')

# PDFs
for path in ['product/01-guide/الدليل-العملي-للمستقل-العربي.pdf',
             'product/03-templates/حزمة-العقود-والعروض-والفواتير-والرسائل.pdf',
             'product/04-prompts/100-برومبت-عربي-للمستقلين.pdf',
             'product/05-checklists/قوائم-التحقق-وتقويم-المحتوى.pdf',
             'product/START-HERE.pdf',
             'site/assets/عينة-مجانية-من-المنظومة.pdf']:
    pdf = pdfium.PdfDocument(path)
    txt = ''.join(pdf[i].get_textpage().get_text_range() for i in range(len(pdf)))
    check(len(pdf) >= 1 and len(txt) > 200, f'PDF readable: {os.path.basename(path)} ({len(pdf)}p)')

# DOCX templates
for fn in ['contract.docx','proposal.docx','invoice.docx','emails.docx']:
    d = Document('product/03-templates/' + fn)
    txt = '\n'.join(p.text for p in d.paragraphs)
    check(len(txt) > 100, f'DOCX readable: {fn}')

# Prompts
prompts = json.load(open('product/04-prompts/100-برومبت-عربي-للمستقل.json', encoding='utf-8'))
check(len(prompts) == 100, 'Exactly 100 prompts')
check(len(set(p['category'] for p in prompts)) == 10, '10 prompt categories')
check(all(len(p['prompt']) > 40 for p in prompts), 'No empty/filler prompts')

# Site
html = open('site/index.html', encoding='utf-8').read()
check('dir="rtl"' in html and 'lang="ar"' in html, 'Arabic RTL landing page')
for ref in re.findall(r'(?:href|src)="(assets/[^"]+)"', html):
    check(os.path.exists('site/' + ref), f'Site asset exists: {ref}')

print('\n' + ('ALL CHECKS PASSED' if not errors else f'{len(errors)} CHECKS FAILED'))
raise SystemExit(1 if errors else 0)
