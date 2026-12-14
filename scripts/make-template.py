"""Builds template/Snack Shop Template.xlsx: the seller's Google Sheet template.
Upload it to Google Drive with "convert to Google Sheets" (that's how the live template was made).
Header notes explain every column; dropdowns stop typos. Sample data matches demo/demo-shop.json.
Run: python3 scripts/make-template.py   (needs openpyxl)"""
import json, os, datetime
from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = os.path.join(os.path.dirname(__file__), "..")
demo = json.load(open(os.path.join(ROOT, "demo", "demo-shop.json")))
tabs = demo["tabs"]

HEAD_FILL = PatternFill("solid", fgColor="B3261E")
HEAD_FONT = Font(bold=True, color="FFFFFF")
NOTE_FONT = Font(italic=True, color="7A6656")

wb = Workbook()

def sheet(name, headers, notes, rows, widths=None):
    ws = wb.create_sheet(name)
    ws.append(headers)
    for i, h in enumerate(headers, start=1):
        c = ws.cell(row=1, column=i)
        c.fill, c.font = HEAD_FILL, HEAD_FONT
        if h in notes:
            c.comment = Comment(notes[h], "Sheet Shop", width=320, height=140)
    for r in rows:
        ws.append([r.get(h) for h in headers])
    ws.freeze_panes = "A2"
    for i, h in enumerate(headers, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = (widths or {}).get(h, max(12, len(h) + 4))
    return ws

def dropdown(ws, col_letter, options, rows=200):
    dv = DataValidation(type="list", formula1='"' + ",".join(options) + '"', allow_blank=True, showErrorMessage=True,
                        errorTitle="Pick from the list", error="Please choose one of: " + ", ".join(options))
    ws.add_data_validation(dv)
    dv.add(col_letter + "2:" + col_letter + str(rows))

def number_only(ws, col_letter, rows=200, minimum=0):
    dv = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1=str(minimum), allow_blank=True,
                        showErrorMessage=True, errorTitle="Numbers only", error="Type a number, e.g. 28 or 16.50 (no S$ needed).")
    ws.add_data_validation(dv)
    dv.add(col_letter + "2:" + col_letter + str(rows))

# --- Start here ------------------------------------------------------------------------------
ws = wb.active
ws.title = "Start here"
lines = [
    ("Sheet Shop: your shop lives in this Google Sheet", Font(bold=True, size=16, color="B3261E")),
    ("", None),
    ("1. Fill in Settings, Products and (optionally) the deal tabs. Hover a red header to see what goes in it.", None),
    ("2. Photos: upload them to a Google Drive folder, put the folder's name in Settings > images_folder, and type each photo's file name in Products > image.", None),
    ("   Or paste a full https:// link to a photo. Please do NOT paste pictures into cells: the website can't read those.", None),
    ("   Keep photos under 2 MB (phone photos are fine; screenshots of 4000px are not).", None),
    ("3. Extensions > Apps Script, paste the Code.gs file, save, then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).", None),
    ("4. Reload this Sheet, open the new 'Sheet Shop' menu > Show connection details, and send the URL + secret to Beng.", None),
    ("", None),
    ("Orders arrive in the Orders tab. The Status and Notes columns are yours: New, Paid, Packed, Collected or Cancelled.", None),
    ("Cancelled orders give their stock back automatically. You can edit an order's items text and stock follows it.", None),
    ("Changed prices or products? Open your shop link with /refresh at the end, e.g. snacks.verydabeng.com/your-shop/refresh", None),
    ("", None),
    ("Don't rename the tabs or the header row: the website reads them by name. You can add extra columns at the end.", NOTE_FONT),
]
for text, font in lines:
    ws.append([text])
    if font:
        ws.cell(row=ws.max_row, column=1).font = font
ws.column_dimensions["A"].width = 150

# --- Settings ----------------------------------------------------------------------------------
settings_notes = {
    "shop_name": "Shown at the top of your shop.",
    "whatsapp": "Your WhatsApp number, e.g. +65 9123 4567. Customers get a button to send you their order. Leave blank to hide the button.",
    "cutoff_date": "Last day you accept orders (inclusive). Leave blank for no cut-off.",
    "currency": "SGD (the only one supported for now).",
    "notice": "A short line under your shop name: where you bake, pickup times...",
    "order_prefix": "Order numbers look like CNY-7K3F. This is the first part (up to 6 letters/numbers).",
    "images_folder": "Name (or link) of the Google Drive folder with your product photos.",
}
ws = sheet("Settings", ["key", "value", "what it means"], {"key": "Don't change the keys in this column.", "value": "Your setting."}, [], {"key": 18, "value": 40, "what it means": 90})
for r in tabs["Settings"]:
    v = r["value"]
    if r["key"] == "cutoff_date":
        v = datetime.date.fromisoformat(v)
    if r["key"] == "shop_name":
        v = "My CNY Goodies"
    ws.append([r["key"], v, settings_notes.get(r["key"], "")])
    if r["key"] == "cutoff_date":
        ws.cell(row=ws.max_row, column=2).number_format = "yyyy-mm-dd"
    ws.cell(row=ws.max_row, column=3).font = NOTE_FONT

# --- Products ----------------------------------------------------------------------------------
ws = sheet("Products", ["sku", "name", "variant", "category", "unit_price", "image", "available", "stock"], {
    "sku": "A short unique code, e.g. PT-L. Letters, numbers, - and _ only. Deals refer to products by this code.",
    "name": "Product name customers see.",
    "variant": "Optional: size or pack, e.g. Large jar, 50 pcs.",
    "category": "Optional: groups products on the page, and 'category:X' deals use it.",
    "unit_price": "Price for one, in dollars (28 or 16.50). No S$ needed.",
    "image": "File name of the photo in your images folder (e.g. pineapple-tarts.jpg), a Google Drive share link, or a full https:// link. Don't paste pictures into the cell.",
    "available": "TRUE to sell, FALSE to hide the + button (shown as Not available).",
    "stock": "How many you can make in total. Blank = unlimited. The shop shows 'Only N left' and stops at 0. Cancelled orders give stock back.",
}, tabs["Products"], {"name": 22, "variant": 22, "image": 30})
dropdown(ws, "G", ["TRUE", "FALSE"])
number_only(ws, "E"); number_only(ws, "H")

ws = sheet("Tiers", ["sku", "min_qty", "unit_price"], {
    "sku": "Which product (its sku).",
    "min_qty": "Buy at least this many (2 or more)...",
    "unit_price": "...and each one costs this. The best matching row wins.",
}, tabs["Tiers"])
number_only(ws, "B", minimum=2); number_only(ws, "C")

ws = sheet("Bundles", ["bundle_id", "type", "name", "items", "pool", "qty", "price", "apply_to"], {
    "bundle_id": "Any short unique id.",
    "type": "fixed = an exact set (e.g. 1 tart + 1 love letters). pick_any = any N from a pool (e.g. any 3 cookies).",
    "name": "Name customers see, e.g. CNY Duo.",
    "items": "For fixed: the set, like 'PT-L x1, LL-M x1'.",
    "pool": "For pick_any: ALL, category:Cookies, or a list of skus like 'KB-M, AC-M'.",
    "qty": "For pick_any: how many make one set.",
    "price": "Price of one set, in dollars.",
    "apply_to": "For pick_any: highest = the priciest items go into the deal (best for customers); lowest = the cheapest (protects your margin).",
}, tabs["Bundles"], {"items": 24, "pool": 20})
dropdown(ws, "B", ["fixed", "pick_any"]); dropdown(ws, "H", ["highest", "lowest"]); number_only(ws, "G")

ws = sheet("Fulfilment", ["option", "fee", "free_above", "note", "needs_address"], {
    "option": "Pickup or delivery choice customers see.",
    "fee": "Fee in dollars (0 for free).",
    "free_above": "Optional: fee is waived when the order (after discounts) reaches this amount.",
    "note": "Optional: where/when, e.g. Tampines, 10am-8pm.",
    "needs_address": "Optional: TRUE to ask for an address. Blank = ask when the option mentions 'deliver'.",
}, tabs["Fulfilment"], {"option": 18, "note": 34})
number_only(ws, "B"); number_only(ws, "C"); dropdown(ws, "E", ["TRUE", "FALSE"])

ws = sheet("AddOns", ["name", "price", "per", "applies_to"], {
    "name": "Extra customers can tick, e.g. Gift wrap.",
    "price": "Price in dollars.",
    "per": "item = per matching jar; order = once per order.",
    "applies_to": "Optional: skus it applies to (e.g. 'PT-L, LL-M'). Blank = all products.",
}, tabs["AddOns"], {"name": 18})
dropdown(ws, "C", ["item", "order"]); number_only(ws, "B")

ws = sheet("Discounts", ["code", "type", "value", "min_spend", "stackable"], {
    "code": "Promo code customers type. Leave BLANK for an automatic discount.",
    "type": "percent or amount.",
    "value": "10 = 10% (percent) or S$10 off (amount).",
    "min_spend": "Optional: minimum order (items + extras) before it applies.",
    "stackable": "TRUE = can combine with other stackable discounts. Otherwise the single best discount is used.",
}, tabs["Discounts"])
dropdown(ws, "B", ["percent", "amount"]); dropdown(ws, "E", ["TRUE", "FALSE"]); number_only(ws, "C"); number_only(ws, "D")

ORDER_HEADERS = ["timestamp", "order_no", "name", "phone", "fulfilment", "address", "preferred_date", "items",
                 "subtotal", "bundle_savings", "addons", "discount", "delivery_fee", "total", "customer_notes", "Status", "Notes"]
ws = sheet("Orders", ORDER_HEADERS, {
    "timestamp": "Filled in by the website. Columns up to customer_notes are written for you.",
    "items": "Units per sku before the first '|'. If you change an order, edit this (e.g. PT-L x3) and stock follows.",
    "bundle_savings": "Savings from bundles and quantity tiers.",
    "total": "What the customer should pay you.",
    "Status": "Yours: New, Paid, Packed, Collected or Cancelled. Cancelled orders give their stock back.",
    "Notes": "Yours: anything you want to remember.",
}, [], {"items": 40, "address": 30, "customer_notes": 30, "timestamp": 20})
dropdown(ws, "P", ["New", "Paid", "Packed", "Collected", "Cancelled"], rows=2000)

# --- Summary: units ordered per product (not cancelled) ----------------------------------------
ws = sheet("Summary", ["sku", "name", "variant", "stock", "ordered", "remaining"], {
    "ordered": "Units in orders that aren't Cancelled (bundles count their items).",
    "remaining": "stock minus ordered. Blank when stock is unlimited.",
}, [])
for i in range(2, 52):
    ws.append([
        '=IF(Products!A{0}="","",Products!A{0})'.format(i),
        '=IF(A{0}="","",Products!B{0})'.format(i),
        '=IF(A{0}="","",Products!C{0})'.format(i),
        '=IF(A{0}="","",Products!H{0})'.format(i),
        ('=IF(A{0}="","",SUMPRODUCT((LOWER(Orders!$P$2:$P$2000)<>"cancelled")*IFERROR(VALUE(REGEXEXTRACT(Orders!$H$2:$H$2000,'
         '"(?:^|, )"&A{0}&" x(\\d+)")),0)))').format(i),
        '=IF(OR(A{0}="",D{0}=""),"",D{0}-E{0})'.format(i),
    ])

os.makedirs(os.path.join(ROOT, "template"), exist_ok=True)
out = os.path.join(ROOT, "template", "Snack Shop Template.xlsx")
wb.save(out)
print("wrote", out, os.path.getsize(out))
