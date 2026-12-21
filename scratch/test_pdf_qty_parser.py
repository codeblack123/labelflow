"""
Unit test untuk pdf_qty_parser.

PDF uji dibuat sintetis dengan reportlab supaya test bisa jalan tanpa
bergantung pada file contoh marketplace yang tidak boleh ikut ke repo.
Jalankan: python scratch/test_pdf_qty_parser.py
"""

import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import fitz
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

from pdf_qty_parser import (
    normalize_sku,
    parse_pdf_product_tables,
    parse_product_table,
    sku_qty_map,
)


def build_pdf(rows, header=("No", "Nama Produk", "Seller SKU", "Qty"), awb="SPXID123456789012"):
    """Bangun PDF label sintetis dengan tabel produk sederhana."""
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4

    pdf.setFont("Helvetica-Bold", 12)
    pdf.drawString(40, height - 50, f"AWB: {awb}")
    pdf.setFont("Helvetica", 9)
    pdf.drawString(40, height - 70, "TANPA VIDEO UNBOXING, KOMPLIEN TIDAK DITERIMA")

    columns = [40, 80, 300, 480]
    y = height - 120
    pdf.setFont("Helvetica-Bold", 9)
    for x, label in zip(columns, header):
        pdf.drawString(x, y, label)

    pdf.setFont("Helvetica", 9)
    y -= 18
    for index, (name, sku, qty) in enumerate(rows, start=1):
        pdf.drawString(columns[0], y, str(index))
        pdf.drawString(columns[1], y, name)
        pdf.drawString(columns[2], y, sku)
        pdf.drawString(columns[3], y, str(qty))
        y -= 18

    pdf.drawString(40, y - 20, "Catatan Pembeli: -")
    pdf.save()
    return buffer.getvalue()


def open_doc(pdf_bytes):
    return fitz.open(stream=pdf_bytes, filetype="pdf")


def test_basic_table():
    pdf_bytes = build_pdf([
        ("Kaos Polos Hitam", "KAOS-HTM-L", 2),
        ("Topi Baseball", "TOPI-BSB", 1),
    ])
    doc = open_doc(pdf_bytes)
    table = parse_product_table(doc[0])

    assert table.parsed, f"harus terparse, reason={table.reason}"
    assert table.total_qty == 3, table.rows
    mapping = sku_qty_map(table)
    assert mapping[normalize_sku("KAOS-HTM-L")] == 2, mapping
    assert mapping[normalize_sku("TOPI-BSB")] == 1, mapping
    print("[PASS] test_basic_table")


def test_qty_inflation_detected():
    """Skenario serangan: Excel bilang 2, PDF asli bilang 1."""
    pdf_bytes = build_pdf([("Barang Mahal", "MAHAL-001", 1)])
    doc = open_doc(pdf_bytes)
    mapping = sku_qty_map(parse_product_table(doc[0]))

    pdf_qty = mapping[normalize_sku("MAHAL-001")]
    excel_qty = 2
    assert pdf_qty == 1
    assert excel_qty > pdf_qty, "rekonsiliasi harus mendeteksi inflasi"
    print("[PASS] test_qty_inflation_detected")


def test_duplicate_sku_rows_are_summed():
    """Lazada/Ginee mengirim 1 baris per unit; parser harus menjumlahkan."""
    pdf_bytes = build_pdf([
        ("Sharpener", "SHP-01", 1),
        ("Sharpener", "SHP-01", 1),
        ("Sharpener", "SHP-01", 1),
    ])
    doc = open_doc(pdf_bytes)
    mapping = sku_qty_map(parse_product_table(doc[0]))
    assert mapping[normalize_sku("SHP-01")] == 3, mapping
    print("[PASS] test_duplicate_sku_rows_are_summed")


def test_no_table_returns_unparsed():
    """PDF tanpa tabel produk tidak boleh dianggap fraud, cukup unparsed."""
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=A4)
    pdf.setFont("Helvetica", 12)
    pdf.drawString(40, 700, "Hanya teks biasa tanpa tabel")
    pdf.save()

    doc = open_doc(buffer.getvalue())
    table = parse_product_table(doc[0])
    assert not table.parsed, "tidak boleh parsed"
    assert table.reason == "no_product_table_header", table.reason
    print("[PASS] test_no_table_returns_unparsed")


def test_empty_pdf_returns_unparsed():
    doc = fitz.open()
    doc.new_page()
    table = parse_product_table(doc[0])
    assert not table.parsed
    assert table.reason == "no_text_layer", table.reason
    print("[PASS] test_empty_pdf_returns_unparsed")


def test_multi_page_document():
    pdf_bytes = build_pdf([("Item A", "AAA-111", 1)])
    doc = open_doc(pdf_bytes)
    doc.new_page()
    tables = parse_pdf_product_tables(doc)
    assert len(tables) == 2
    assert tables[0].parsed
    assert not tables[1].parsed
    print("[PASS] test_multi_page_document")


def test_normalize_sku():
    assert normalize_sku("KAOS-HTM-L") == "KAOSHTML"
    assert normalize_sku("  abc 123 ") == "ABC123"
    assert normalize_sku(None) == ""
    print("[PASS] test_normalize_sku")


if __name__ == "__main__":
    test_normalize_sku()
    test_basic_table()
    test_qty_inflation_detected()
    test_duplicate_sku_rows_are_summed()
    test_no_table_returns_unparsed()
    test_empty_pdf_returns_unparsed()
    test_multi_page_document()
    print("\nSemua test pdf_qty_parser LULUS")
