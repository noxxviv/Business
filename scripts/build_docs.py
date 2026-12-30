# -*- coding: utf-8 -*-
"""Generate RTL Arabic DOCX templates and polished PDFs from the product content."""
import os, re, glob
import arabic_reshaper
from bidi.algorithm import get_display
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor
from reportlab.pdfgen import canvas
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH

pdfmetrics.registerFont(TTFont('Amiri', '/tmp/fonts/Amiri-Regular.ttf'))
pdfmetrics.registerFont(TTFont('AmiriBold', '/tmp/fonts/Amiri-Bold.ttf'))

NAVY = HexColor('#14213D')
TEAL = HexColor('#0F766E')
GOLD = HexColor('#C99700')
INK = HexColor('#1E293B')
MUTED = HexColor('#64748B')
LIGHT = HexColor('#F1F5F9')
W, H = A4
MARGIN = 54


def shape(s):
    return get_display(arabic_reshaper.reshape(s))


def wrap(c, text, font, size, max_w):
    words = text.split(' ')
    lines, cur = [], ''
    for w in words:
        trial = (cur + ' ' + w).strip()
        if pdfmetrics.stringWidth(shape(trial), font, size) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


class PdfBuilder:
    def __init__(self, path, title, subtitle=''):
        self.c = canvas.Canvas(path, pagesize=A4)
        self.c.setTitle(title)
        self.path = path
        self.y = H - 64
        self.page = 1
        self.header(title, subtitle)

    def header(self, title, subtitle=''):
        c = self.c
        c.setFillColor(NAVY)
        c.rect(0, H - 86, W, 86, stroke=0, fill=1)
        c.setFillColor(GOLD)
        c.rect(0, H - 90, W, 4, stroke=0, fill=1)
        c.setFillColor(HexColor('#FFFFFF'))
        c.setFont('AmiriBold', 20)
        c.drawRightString(W - MARGIN, H - 46, shape(title))
        if subtitle:
            c.setFont('Amiri', 10)
            c.setFillColor(HexColor('#CBD5E1'))
            c.drawRightString(W - MARGIN, H - 68, shape(subtitle))
        self.y = H - 122

    def footer(self):
        c = self.c
        c.setStrokeColor(HexColor('#E2E8F0'))
        c.line(MARGIN, 44, W - MARGIN, 44)
        c.setFont('Amiri', 8)
        c.setFillColor(MUTED)
        c.drawRightString(W - MARGIN, 28, shape('منظومة المستقل العربي · Freelancer OS'))
        c.drawString(MARGIN, 28, str(self.page))

    def ensure(self, need=40):
        if self.y - need < 62:
            self.footer()
            self.c.showPage()
            self.page += 1
            self.y = H - 64
            return True
        return False

    def paragraph(self, text, size=11, font='Amiri', color=INK, leading=None, x_right=W - MARGIN, max_w=None, bold=False):
        max_w = max_w or (W - 2 * MARGIN)
        leading = leading or size * 1.75
        f = 'AmiriBold' if bold else font
        for line in wrap(self.c, text, f, size, max_w):
            self.ensure(leading)
            self.c.setFont(f, size)
            self.c.setFillColor(color)
            self.c.drawRightString(x_right, self.y, shape(line))
            self.y -= leading
        self.y -= 4

    def rule(self):
        self.ensure(20)
        self.c.setStrokeColor(HexColor('#CBD5E1'))
        self.c.setLineWidth(0.6)
        self.c.line(MARGIN, self.y, W - MARGIN, self.y)
        self.y -= 16

    def heading(self, text, level=1):
        size = {1: 16, 2: 13, 3: 11.5}.get(level, 11.5)
        color = TEAL if level == 1 else NAVY
        self.ensure(size * 2.5)
        self.y -= 6
        if level <= 2:
            self.c.setFillColor(LIGHT)
            self.c.rect(MARGIN, self.y - 6, W - 2 * MARGIN, size + 14, stroke=0, fill=1)
            self.c.setFillColor(TEAL)
            self.c.rect(W - MARGIN - 4, self.y - 6, 4, size + 14, stroke=0, fill=1)
        self.paragraph(text, size=size, font='AmiriBold', color=color, bold=True)
        self.y -= 4

    def table(self, rows, col_widths=None, size=9.5):
        ncols = max(len(r) for r in rows)
        col_widths = col_widths or [(W - 2 * MARGIN) / ncols] * ncols
        total = sum(col_widths)
        for ri, row in enumerate(rows):
            cells = [wrap(self.c, str(row[i] if i < len(row) else ''), 'AmiriBold' if ri == 0 else 'Amiri', size, col_widths[i] - 12) for i in range(ncols)]
            h = max(1, max(len(c) for c in cells)) * (size * 1.55) + 12
            self.ensure(h + 6)
            x_right = W - MARGIN
            for ci in range(ncols):
                x_left = x_right - col_widths[ci]
                self.c.setFillColor(TEAL if ri == 0 else (LIGHT if ri % 2 == 0 else HexColor('#FFFFFF')))
                self.c.rect(x_left, self.y - h, col_widths[ci], h, stroke=0, fill=1)
                self.c.setStrokeColor(HexColor('#D8E0EA'))
                self.c.setLineWidth(0.5)
                self.c.rect(x_left, self.y - h, col_widths[ci], h, stroke=1, fill=0)
                ty = self.y - 6 - size * 1.55
                for line in cells[ci]:
                    self.c.setFont('AmiriBold' if ri == 0 else 'Amiri', size)
                    self.c.setFillColor(HexColor('#FFFFFF') if ri == 0 else INK)
                    self.c.drawRightString(x_right - 6, ty, shape(line))
                    ty -= size * 1.55
                x_right = x_left
            self.y -= h
        self.y -= 10

    def from_markdown(self, text):
        lines = text.splitlines()
        i = 0
        while i < len(lines):
            line = lines[i].rstrip()
            if not line.strip():
                i += 1; continue
            if line.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s:\-|]+\|$', lines[i+1].strip()):
                rows = []
                rows.append([c.strip() for c in line.strip().strip('|').split('|')])
                i += 2
                while i < len(lines) and lines[i].strip().startswith('|'):
                    rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                    i += 1
                self.table(rows)
                continue
            if line.startswith('---'):
                self.rule()
            elif line.startswith('# '):
                self.heading(line[2:].strip(), 1)
            elif line.startswith('## '):
                self.heading(line[3:].strip(), 2)
            elif line.startswith('### '):
                self.heading(line[4:].strip(), 3)
            elif line.startswith('> '):
                self.paragraph(line[2:].strip(), size=10, color=GOLD)
            else:
                clean = re.sub(r'\*\*(.*?)\*\*', r'\1', line)
                clean = re.sub(r'`([^`]*)`', r'\1', clean)
                if clean.startswith('- '):
                    clean = '• ' + clean[2:]
                self.paragraph(clean.strip(), size=10.5)
            i += 1

    def save(self):
        self.footer()
        self.c.save()


def md_to_docx(md_text, path, title):
    doc = Document()
    section = doc.sections[0]
    section.right_margin = Cm(2.2)
    section.left_margin = Cm(2.2)
    st = doc.styles['Normal']
    st.font.name = 'Arial'
    st.font.size = Pt(11)
    lines = md_text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].rstrip()
        if not line.strip():
            i += 1; continue
        if line.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s:\-|]+\|$', lines[i+1].strip()):
            rows = [[c.strip() for c in line.strip().strip('|').split('|')]]
            i += 2
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                i += 1
            t = doc.add_table(rows=len(rows), cols=len(rows[0]))
            t.style = 'Table Grid'
            for ri, row in enumerate(rows):
                for ci, val in enumerate(row):
                    cell = t.cell(ri, ci)
                    p = cell.paragraphs[0]
                    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
                    r = p.add_run(re.sub(r'\*\*(.*?)\*\*', r'\1', val))
                    r.bold = (ri == 0)
            continue
        if line.startswith('---'):
            doc.add_paragraph('─' * 40).alignment = WD_ALIGN_PARAGRAPH.CENTER
        elif line.startswith('# '):
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            r = p.add_run(line[2:].strip()); r.bold = True; r.font.size = Pt(18); r.font.color.rgb = RGBColor(0x14,0x21,0x3D)
        elif line.startswith('## ') or line.startswith('### '):
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            r = p.add_run(line.lstrip('#').strip()); r.bold = True; r.font.size = Pt(13); r.font.color.rgb = RGBColor(0x0F,0x76,0x6E)
        else:
            clean = re.sub(r'\*\*(.*?)\*\*', r'\1', line)
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            if clean.startswith('> '):
                clean = clean[2:]
                p.paragraph_format.right_indent = Cm(0.6)
            r = p.add_run(clean.strip())
            if line.startswith('- '):
                p.paragraph_format.right_indent = Cm(0.5)
        i += 1
    doc.save(path)


def main():
    os.makedirs('product/01-guide', exist_ok=True)
    os.makedirs('product/03-templates', exist_ok=True)
    os.makedirs('product/04-prompts', exist_ok=True)
    os.makedirs('product/05-checklists', exist_ok=True)

    # 1. Guide PDF
    guide = open('product/01-guide/guide.md', encoding='utf-8').read()
    b = PdfBuilder('product/01-guide/الدليل-العملي-للمستقل-العربي.pdf',
                   'الدليل العملي للمستقل العربي', 'التسعير · العقود · التحصيل · إدارة العملاء · الضرائب · الذكاء الاصطناعي')
    b.from_markdown(guide)
    b.save()

    # 2. Editable DOCX templates
    tpl_files = ['contract.md', 'proposal.md', 'invoice.md', 'emails.md']
    for fn in tpl_files:
        text = open('product/03-templates/' + fn, encoding='utf-8').read()
        md_to_docx(text, 'product/03-templates/' + fn.replace('.md', '.docx'), fn)
    # Combined PDF of templates
    b = PdfBuilder('product/03-templates/حزمة-العقود-والعروض-والفواتير-والرسائل.pdf',
                   'حزمة القوالب الجاهزة', 'انسخ وعدّل · عقد · عرض سعر · فاتورة · 10 رسائل جاهزة')
    for idx, fn in enumerate(tpl_files):
        if idx:
            b.c.showPage(); b.page += 1; b.y = H - 64
            b.header(fn.replace('.md',''), 'قالب قابل للتعديل')
        b.from_markdown(open('product/03-templates/' + fn, encoding='utf-8').read())
    b.save()

    # 3. Prompts PDF
    prompts = open('product/04-prompts/100-برومبت-عربي-للمستقل.md', encoding='utf-8').read()
    b = PdfBuilder('product/04-prompts/100-برومبت-عربي-للمستقلين.pdf',
                   'مكتبة 100 برومبت عربي للمستقل', '10 فئات عملية · جاهزة للنسخ في ChatGPT / Gemini / Claude')
    b.from_markdown(prompts)
    b.save()

    # 4. Checklists PDF
    checks = open('product/05-checklists/قوائم-التحقق-للمستقل.md', encoding='utf-8').read()
    b = PdfBuilder('product/05-checklists/قوائم-التحقق-وتقويم-المحتوى.pdf',
                   'قوائم التحقق وتقويم المحتوى', '6 قوائم عملية + خطة محتوى 30 يوماً')
    b.from_markdown(checks)
    b.save()

    # 5. Start here PDF
    start = open('product/START-HERE.md', encoding='utf-8').read()
    b = PdfBuilder('product/START-HERE.pdf', 'ابدأ من هنا',
                   'أربع خطوات خلال 30 دقيقة تبدأ بها استخدام المنظومة')
    b.from_markdown(start)
    b.save()

    print('PDFs + DOCX built')

if __name__ == '__main__':
    main()
