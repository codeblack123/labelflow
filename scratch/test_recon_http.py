"""
Uji integrasi HTTP: pastikan blok rekonsiliasi benar-benar terpasang di
/process-labels dan /process-labels-with-stats, dan mengembalikan 409
QTY_MISMATCH saat Excel menggelembungkan qty.

Supabase di-monkeypatch agar tidak menyentuh jaringan.

Jalankan: python scratch/test_recon_http.py
"""

import io
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pandas as pd
from fastapi.testclient import TestClient
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

import main

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_tmp_http")
os.makedirs(OUT_DIR, exist_ok=True)

PASSED, FAILED = [], []


def check(name, cond, detail=""):
    if cond:
        PASSED.append(name)
        print(f"  [PASS] {name}")
    else:
        FAILED.append(f"{name} :: {detail}")
        print(f"  [FAIL] {name} :: {detail}")


# --------------------------------------------------------------------------
# Stub Supabase: semua GET -> [], semua POST -> []
# --------------------------------------------------------------------------
async def fake_supabase_fetch(method, endpoint, data=None, params=None, headers=None):
    return []


async def fake_get_toolkit_features():
    return [{"feature_key": "qty_reconciliation_mode_enforce", "is_locked": True}]


def _features_with_mode(mode):
    """Bangun stub feature flag untuk mode rekonsiliasi tertentu."""

    async def _inner():
        return [{"feature_key": f"qty_reconciliation_mode_{mode}", "is_locked": True}]

    return _inner


main.supabase_fetch = fake_supabase_fetch
main.get_toolkit_features = fake_get_toolkit_features


# AWB realistis: harus cocok dengan pola extract_all_awb_candidates()
# (SPXID + 10-18 digit) DAN pola has_awb_barcode di is_junk_page().
# AWB karangan seperti "AWB-TEST-001" tidak match pola mana pun sehingga
# halaman dianggap junk dan rekonsiliasi tidak pernah tercapai.
TEST_AWB = "SPXID0123456789"
TEST_ORDER_ID = "ORDERTEST001"


def make_label_pdf(path, awb, rows):
    """
    Label resi sintetis yang LOLOS filter is_junk_page().

    is_junk_page() menganggap halaman bertabel lama sebagai sampah kecuali
    ada barcode AWB, alamat penerima, atau marker label. Fixture ini
    menyertakan ketiganya agar halaman diperlakukan sebagai resi asli.
    """
    c = canvas.Canvas(path, pagesize=A4)
    _, height = A4
    c.setFont("Helvetica-Bold", 12)
    c.drawString(40, height - 50, f"AWB: {awb}")
    c.setFont("Helvetica", 9)
    c.drawString(40, height - 66, "Penerima: Budi Santoso, Kecamatan Menteng, Kota Jakarta Pusat 10310")
    c.drawString(40, height - 78, "Wajib video unboxing, tidak terima komplain tanpa video")
    c.setFont("Helvetica-Bold", 10)
    c.drawString(40, height - 100, "#")
    c.drawString(200, height - 100, "SKU")
    c.drawString(420, height - 100, "Qty")
    c.setFont("Helvetica", 10)
    y = height - 125
    for idx, (sku, qty) in enumerate(rows, start=1):
        c.drawString(40, y, str(idx))
        c.drawString(200, y, sku)
        c.drawString(420, y, str(qty))
        y -= 18
    c.setFont("Helvetica", 9)
    c.drawString(40, y - 20, "Subtotal")
    c.save()


def make_excel(path, rows):
    df = pd.DataFrame(rows, columns=["AWB/No. Tracking", "ID Pesanan", "MSKU", "Jumlah"])
    df.to_excel(path, index=False)


def post_process(client, endpoint, excel_path, pdf_path):
    with open(excel_path, "rb") as fx, open(pdf_path, "rb") as fp:
        return client.post(
            endpoint,
            files={
                "excel_file": ("test.xlsx", fx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                "pdf_files": ("test.pdf", fp, "application/pdf"),
            },
            data={
                "priority_kembar": "false",
                "sort_by_sku_count": "false",
                "include_global_msku": "false",
                "picker_name": "TESTER",
                "gudang_id": "gudang-test",
                "username": "tester",
                "tenant_id": "tenant-test",
            },
        )


def main_test():
    print("=" * 70)
    print("UJI INTEGRASI HTTP REKONSILIASI QTY")
    print("=" * 70)

    client = TestClient(main.app, raise_server_exceptions=False)

    # ---------------------------------------------------------- endpoint admin
    print("\n[1] GET /admin/qty-reconciliation/mode")
    r = client.get("/admin/qty-reconciliation/mode")
    check("admin mode: status 200", r.status_code == 200, f"{r.status_code} {r.text[:200]}")
    if r.status_code == 200:
        body = r.json()
        check("admin mode: success", body.get("success") is True, str(body))
        check("admin mode: mode enforce", body.get("mode") == "enforce", str(body))
        check(
            "admin mode: available_modes",
            body.get("available_modes") == ["off", "audit", "enforce"],
            str(body.get("available_modes")),
        )

    print("\n[2] GET /admin/qty-reconciliation/audit")
    r = client.get("/admin/qty-reconciliation/audit?limit=5")
    check("admin audit: status 200", r.status_code == 200, f"{r.status_code} {r.text[:200]}")
    if r.status_code == 200:
        check("admin audit: success", r.json().get("success") is True, r.text[:200])

    print("\n[3] POST /admin/qty-reconciliation/mode (mode tidak valid)")
    r = client.post("/admin/qty-reconciliation/mode", json={"mode": "ngawur"})
    check("admin mode: tolak mode invalid (400)", r.status_code == 400, f"{r.status_code} {r.text[:200]}")

    # ------------------------------------------------------ skenario inflasi
    print("\n[4] /process-labels dengan qty menggelembung -> 409 QTY_MISMATCH")
    pdf_path = os.path.join(OUT_DIR, "label.pdf")
    make_label_pdf(pdf_path, TEST_AWB, [("SKU-MAHAL-999", 1)])
    excel_path = os.path.join(OUT_DIR, "inflated.xlsx")
    make_excel(excel_path, [[TEST_AWB, TEST_ORDER_ID, "SKU-MAHAL-999", 5]])

    r = post_process(client, "/process-labels", excel_path, pdf_path)
    check("inflasi: status 409", r.status_code == 409, f"{r.status_code} {r.text[:400]}")
    if r.status_code == 409:
        detail = r.json().get("detail")
        check("inflasi: detail dict", isinstance(detail, dict), str(type(detail)))
        if isinstance(detail, dict):
            check("inflasi: code QTY_MISMATCH", detail.get("code") == "QTY_MISMATCH", str(detail.get("code")))
            check("inflasi: total >= 1", (detail.get("total") or 0) >= 1, str(detail.get("total")))
            mm = detail.get("mismatches") or []
            check("inflasi: mismatches terisi", len(mm) >= 1, str(mm))
            if mm:
                # SKU di audit row sengaja dinormalisasi (huruf+angka saja) oleh
                # normalize_sku() agar "SKU-MAHAL-999" dan "SKUMAHAL999" dianggap
                # SKU yang sama. Bandingkan dalam bentuk ternormalisasi.
                check(
                    "inflasi: sku benar (ternormalisasi)",
                    mm[0].get("sku") == "SKUMAHAL999",
                    str(mm[0]),
                )
                check("inflasi: excel_qty 5", mm[0].get("excel_qty") == 5, str(mm[0]))
                check("inflasi: pdf_qty 1", mm[0].get("pdf_qty") == 1, str(mm[0]))
                check(
                    "inflasi: status excel_gt_pdf",
                    mm[0].get("status") == "excel_gt_pdf",
                    str(mm[0].get("status")),
                )
                check(
                    "inflasi: order_id canonical",
                    mm[0].get("order_id") == TEST_ORDER_ID,
                    str(mm[0].get("order_id")),
                )

    print("\n[5] /process-labels-with-stats dengan qty menggelembung -> 409")
    r2 = post_process(client, "/process-labels-with-stats", excel_path, pdf_path)
    check("inflasi stats: status 409", r2.status_code == 409, f"{r2.status_code} {r2.text[:400]}")
    if r2.status_code == 409:
        d2 = r2.json().get("detail")
        check(
            "inflasi stats: code QTY_MISMATCH",
            isinstance(d2, dict) and d2.get("code") == "QTY_MISMATCH",
            str(d2)[:200],
        )

    # ------------------------------------------------------- skenario normal
    print("\n[6] /process-labels dengan qty wajar -> tidak 409")
    excel_ok = os.path.join(OUT_DIR, "normal.xlsx")
    make_excel(excel_ok, [[TEST_AWB, TEST_ORDER_ID, "SKU-MAHAL-999", 1]])
    r3 = post_process(client, "/process-labels", excel_ok, pdf_path)
    check("normal: bukan 409", r3.status_code != 409, f"{r3.status_code} {r3.text[:300]}")

    # ------------------------------------------------- mode audit & off
    print("\n[7] mode 'audit' -> tidak 409, tapi tetap mencatat pelanggaran")
    main.get_toolkit_features = _features_with_mode("audit")
    r4 = post_process(client, "/process-labels", excel_path, pdf_path)
    check("audit: bukan 409", r4.status_code != 409, f"{r4.status_code} {r4.text[:300]}")

    print("\n[8] mode 'off' -> rekonsiliasi dilewati sepenuhnya")
    main.get_toolkit_features = _features_with_mode("off")
    r5 = post_process(client, "/process-labels", excel_path, pdf_path)
    check("off: bukan 409", r5.status_code != 409, f"{r5.status_code} {r5.text[:300]}")

    # ------------------------------------------------- PDF tak terbaca
    print("\n[9] PDF tanpa tabel produk -> fail-soft, tidak 409")
    main.get_toolkit_features = _features_with_mode("enforce")
    blank_pdf = os.path.join(OUT_DIR, "blank.pdf")
    c = canvas.Canvas(blank_pdf, pagesize=A4)
    _, h = A4
    c.setFont("Helvetica", 10)
    c.drawString(40, h - 50, f"AWB: {TEST_AWB}")
    c.drawString(40, h - 66, "Penerima: Budi Santoso, Kecamatan Menteng, Kota Jakarta Pusat 10310")
    c.drawString(40, h - 78, "Wajib video unboxing, tidak terima komplain tanpa video")
    c.save()
    r6 = post_process(client, "/process-labels", excel_path, blank_pdf)
    check("pdf tak terbaca: bukan 409", r6.status_code != 409, f"{r6.status_code} {r6.text[:300]}")

    print("\n" + "=" * 70)
    print(f"HASIL: {len(PASSED)} lulus, {len(FAILED)} gagal")
    for f in FAILED:
        print(f"  - {f}")
    return 0 if not FAILED else 1


if __name__ == "__main__":
    sys.exit(main_test())
