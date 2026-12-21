"""
Uji end-to-end rekonsiliasi qty Excel vs tabel produk PDF asli.

Skenario:
  1. Normal          -> tidak ada blocking, status "match"
  2. Inflasi qty     -> blocking "excel_gt_pdf" (vektor fraud)
  3. Qty kurang      -> warning "excel_lt_pdf", tidak memblokir
  4. SKU hilang      -> warning "sku_missing_in_pdf" / "sku_missing_in_excel"
  5. PDF tak terbaca -> warning, tidak memblokir (fail-soft)
  6. Mode off        -> tidak melakukan apa pun
  7. Mode audit      -> blocking terdeteksi tapi TIDAK menghentikan proses
  8. Payload 409     -> bentuk detail sesuai kontrak frontend

Jalankan: python scratch/test_qty_reconciliation.py
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import fitz
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

from pdf_qty_parser import parse_product_table, sku_qty_map
from main import (
    build_qty_mismatch_detail,
    reconcile_excel_with_original_pdf,
    validate_excel_row_quantities,
)

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_tmp_recon")
os.makedirs(OUT_DIR, exist_ok=True)

PASSED = []
FAILED = []


def check(name, condition, detail=""):
    if condition:
        PASSED.append(name)
        print(f"  [PASS] {name}")
    else:
        FAILED.append(f"{name} :: {detail}")
        print(f"  [FAIL] {name} :: {detail}")


def make_label_pdf(path, awb, rows, header=("#", "SKU", "Qty")):
    """Buat PDF label sintetis dengan tabel produk 3 kolom."""
    c = canvas.Canvas(path, pagesize=A4)
    width, height = A4
    c.setFont("Helvetica-Bold", 12)
    c.drawString(40, height - 50, f"AWB: {awb}")
    c.setFont("Helvetica-Bold", 10)
    c.drawString(40, height - 90, header[0])
    c.drawString(200, height - 90, header[1])
    c.drawString(420, height - 90, header[2])
    c.setFont("Helvetica", 10)
    y = height - 115
    for idx, (sku, qty) in enumerate(rows, start=1):
        c.drawString(40, y, str(idx))
        c.drawString(200, y, sku)
        c.drawString(420, y, str(qty))
        y -= 18
    c.setFont("Helvetica", 9)
    c.drawString(40, y - 20, "Subtotal")
    c.save()


def load_pages(path, awb):
    """Bentuk all_pages seperti yang dipakai endpoint proses."""
    doc = fitz.open(path)
    pages = []
    for i, page in enumerate(doc):
        pages.append({
            "page": page,
            "awb": awb,
            "page_num": i + 1,
            "is_junk": False,
        })
    return doc, pages


def main():
    print("=" * 70)
    print("UJI REKONSILIASI QTY EXCEL vs PDF ASLI")
    print("=" * 70)

    # ---------------------------------------------------------------- 1. NORMAL
    print("\n[1] Skenario normal (qty Excel == qty PDF)")
    p1 = os.path.join(OUT_DIR, "normal.pdf")
    make_label_pdf(p1, "AWB001", [("SKU-AAA-111", 2), ("SKU-BBB-222", 1)])
    doc1, pages1 = load_pages(p1, "AWB001")

    table = parse_product_table(pages1[0]["page"])
    check("parser mengenali tabel", table.parsed, f"reason={table.reason}")
    check("parser membaca 2 baris", len(table.rows) == 2, f"rows={table.rows}")
    check("total qty = 3", table.total_qty == 3, f"total={table.total_qty}")

    awb_to_items = {
        "AWB001": [
            {"msku": "SKU-AAA-111", "jumlah": 2},
            {"msku": "SKU-BBB-222", "jumlah": 1},
        ]
    }
    mapping = {"AWB001": "ORDER-1"}
    res = reconcile_excel_with_original_pdf(awb_to_items, pages1, mapping, "enforce")
    check("normal: tidak ada blocking", len(res["blocking"]) == 0, str(res["blocking"]))
    check("normal: tidak ada warning", len(res["warnings"]) == 0, str(res["warnings"]))
    check("normal: 1 order diperiksa", res["checked_orders"] == 1, str(res["checked_orders"]))
    check(
        "normal: audit mencatat 2 baris match",
        len([r for r in res["audit_rows"] if r["status"] == "match"]) == 2,
        str([r["status"] for r in res["audit_rows"]]),
    )
    doc1.close()

    # ----------------------------------------------------------- 2. INFLASI QTY
    print("\n[2] Skenario inflasi qty (Excel 5, PDF 1) -> harus BLOCK")
    p2 = os.path.join(OUT_DIR, "inflated.pdf")
    make_label_pdf(p2, "AWB002", [("SKU-MAHAL-999", 1)])
    doc2, pages2 = load_pages(p2, "AWB002")
    awb_to_items2 = {"AWB002": [{"msku": "SKU-MAHAL-999", "jumlah": 5}]}
    res2 = reconcile_excel_with_original_pdf(
        awb_to_items2, pages2, {"AWB002": "ORDER-2"}, "enforce"
    )
    check("inflasi: 1 blocking", len(res2["blocking"]) == 1, str(res2["blocking"]))
    if res2["blocking"]:
        b = res2["blocking"][0]
        check("inflasi: status excel_gt_pdf", b["status"] == "excel_gt_pdf", b["status"])
        check("inflasi: excel_qty=5", b["excel_qty"] == 5, str(b["excel_qty"]))
        check("inflasi: pdf_qty=1", b["pdf_qty"] == 1, str(b["pdf_qty"]))
        check("inflasi: order_id kanonik", b["order_id"] == "ORDER-2", b["order_id"])
    doc2.close()

    # ------------------------------------------------------------ 3. QTY KURANG
    print("\n[3] Skenario qty kurang (Excel 1, PDF 3) -> WARN saja")
    p3 = os.path.join(OUT_DIR, "under.pdf")
    make_label_pdf(p3, "AWB003", [("SKU-CCC-333", 3)])
    doc3, pages3 = load_pages(p3, "AWB003")
    res3 = reconcile_excel_with_original_pdf(
        {"AWB003": [{"msku": "SKU-CCC-333", "jumlah": 1}]}, pages3, {}, "enforce"
    )
    check("kurang: tidak blocking", len(res3["blocking"]) == 0, str(res3["blocking"]))
    check(
        "kurang: 1 warning excel_lt_pdf",
        len([w for w in res3["warnings"] if w["status"] == "excel_lt_pdf"]) == 1,
        str([w["status"] for w in res3["warnings"]]),
    )
    doc3.close()

    # -------------------------------------------------------------- 4. SKU HILANG
    print("\n[4] Skenario SKU tidak cocok dua arah -> WARN saja")
    p4 = os.path.join(OUT_DIR, "mismatch_sku.pdf")
    make_label_pdf(p4, "AWB004", [("SKU-PDF-ONLY-777", 1)])
    doc4, pages4 = load_pages(p4, "AWB004")
    res4 = reconcile_excel_with_original_pdf(
        {"AWB004": [{"msku": "SKU-EXCEL-ONLY-888", "jumlah": 1}]}, pages4, {}, "enforce"
    )
    statuses = {w["status"] for w in res4["warnings"]}
    check("sku: tidak blocking", len(res4["blocking"]) == 0, str(res4["blocking"]))
    check("sku: ada sku_missing_in_pdf", "sku_missing_in_pdf" in statuses, str(statuses))
    check("sku: ada sku_missing_in_excel", "sku_missing_in_excel" in statuses, str(statuses))
    doc4.close()

    # --------------------------------------------------------- 5. PDF TAK TERBACA
    print("\n[5] Skenario PDF tanpa tabel produk -> fail-soft (tidak memblokir)")
    p5 = os.path.join(OUT_DIR, "blank.pdf")
    c = canvas.Canvas(p5, pagesize=A4)
    c.setFont("Helvetica", 12)
    c.drawString(40, 700, "Halaman tanpa tabel produk sama sekali")
    c.save()
    doc5, pages5 = load_pages(p5, "AWB005")
    res5 = reconcile_excel_with_original_pdf(
        {"AWB005": [{"msku": "SKU-XYZ-123", "jumlah": 9}]}, pages5, {}, "enforce"
    )
    check("blank: tidak blocking", len(res5["blocking"]) == 0, str(res5["blocking"]))
    check("blank: 1 order tak terparse", res5["unparsed_orders"] == 1, str(res5["unparsed_orders"]))
    doc5.close()

    # ------------------------------------------------------------------ 6. MODE OFF
    print("\n[6] Mode off -> tidak melakukan apa pun")
    res6 = reconcile_excel_with_original_pdf(
        {"AWB002": [{"msku": "SKU-MAHAL-999", "jumlah": 5}]}, [], {}, "off"
    )
    check("off: blocking kosong", res6["blocking"] == [], str(res6["blocking"]))
    check("off: audit kosong", res6["audit_rows"] == [], str(res6["audit_rows"]))
    check("off: checked_orders=0", res6["checked_orders"] == 0, str(res6["checked_orders"]))

    # ---------------------------------------------------------------- 7. MODE AUDIT
    print("\n[7] Mode audit -> selisih terdeteksi tapi tidak memblokir proses")
    p7 = os.path.join(OUT_DIR, "audit.pdf")
    make_label_pdf(p7, "AWB007", [("SKU-AUDIT-555", 1)])
    doc7, pages7 = load_pages(p7, "AWB007")
    res7 = reconcile_excel_with_original_pdf(
        {"AWB007": [{"msku": "SKU-AUDIT-555", "jumlah": 4}]}, pages7, {}, "audit"
    )
    check("audit: mode tercatat", res7["mode"] == "audit", res7["mode"])
    check("audit: selisih tetap terdeteksi", len(res7["blocking"]) == 1, str(res7["blocking"]))
    check("audit: audit_rows terisi", len(res7["audit_rows"]) >= 1, str(len(res7["audit_rows"])))
    doc7.close()

    # ------------------------------------------------------- 8. PAYLOAD 409 FRONTEND
    print("\n[8] Kontrak payload 409 untuk QtyMismatchModal")
    detail = build_qty_mismatch_detail(res2["blocking"])
    check("payload: code QTY_MISMATCH", detail["code"] == "QTY_MISMATCH", detail["code"])
    check("payload: total = 1", detail["total"] == 1, str(detail["total"]))
    check("payload: mismatches list", isinstance(detail["mismatches"], list), str(type(detail["mismatches"])))
    check("payload: message non-kosong", bool(detail["message"]), detail["message"])
    if detail["mismatches"]:
        m = detail["mismatches"][0]
        for field in ("order_id", "sku", "excel_qty", "pdf_qty", "status", "reason"):
            check(f"payload: field {field} ada", field in m, str(m.keys()))

    # ------------------------------------------------- 9. VALIDASI QTY PER BARIS
    print("\n[9] Validasi qty per baris Excel")
    problems = validate_excel_row_quantities({
        "AWB010": [
            {"msku": "SKU-OK", "jumlah": 3},
            {"msku": "SKU-ZERO", "jumlah": 0},
            {"msku": "SKU-BIG", "jumlah": 5000},
            {"msku": "SKU-BAD", "jumlah": "abc"},
        ]
    })
    check("validasi: 3 baris bermasalah", len(problems) == 3, str(problems))

    # ------------------------------------------------------------------- HASIL
    print("\n" + "=" * 70)
    print(f"HASIL: {len(PASSED)} lulus, {len(FAILED)} gagal")
    if FAILED:
        for f in FAILED:
            print(f"  - {f}")
        return 1
    print("SEMUA SKENARIO LULUS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
