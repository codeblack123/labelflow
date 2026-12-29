"""
Self-test end-to-end (mode SIMULASI) untuk fitur "Ginee API Sync (Beta)".

Jalankan dari root project:
    python routes/_selftest_ginee_beta.py

Tidak memanggil Ginee (tidak butuh kredensial). Hanya menguji pipeline:
sync-orders (mock) -> process-batches (mock) -> unduh ZIP + 1 file batch.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Self-test tidak boleh memanggil Ginee: matikan worker index pesanan dan
# arahkan file index ke folder temp supaya tidak menyentuh data/ di project.
os.environ["GINEE_INDEX_ENABLED"] = "0"
os.environ["GINEE_INDEX_PATH"] = os.path.join(
    os.environ.get("TEMP") or os.path.dirname(os.path.abspath(__file__)),
    "ginee_index_selftest.sqlite",
)

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402

from routes.ginee_api_beta import (  # noqa: E402
    _build_mock_label_pdf,
    _group_orders_for_import_batches,
    _label_error_hint,
    _shopee_route_split,
    _short_label_reason,
    router,
)
from routes.ginee_v3_client import (  # noqa: E402
    _strip_bearer,
    build_dashboard_print_payload,
)

app = FastAPI()
app.include_router(router)


async def _wait_job(client: httpx.AsyncClient, job_id: str, timeout: float = 120.0) -> dict:
    waited = 0.0
    while waited < timeout:
        resp = await client.get(f"/api/ginee-v3/jobs/{job_id}")
        resp.raise_for_status()
        job = resp.json()
        if job["status"] in ("done", "error"):
            return job
        await asyncio.sleep(0.3)
        waited += 0.3
    raise TimeoutError(f"Job {job_id} tidak selesai dalam {timeout} detik")


async def _selftest_live_fake(client: httpx.AsyncClient) -> None:
    """Job lookup mode LIVE dengan Ginee palsu (tanpa jaringan / kredensial).

    Menguji janji "akurat tapi tidak lama":
      (a) penyisiran berhenti lebih awal begitu semua nomor ketemu;
      (b) No. Resi dicocokkan lewat batch-get per 100 dan berhenti awal;
      (c) nomor yang tidak ada tidak dicari sampai habis (batas waktu) dan
          dilaporkan `unverified` — BUKAN `not_found`.
    """
    import routes.ginee_api_beta as beta

    fake_pages = [
        [{"orderId": f"SO-{p}{i}-0001", "orderSn": f"SN-{p}{i}-0001",
          "orderStatus": "READY_TO_SHIP"}
         for i in (1, 2, 3)]
        for p in ("A", "B", "C")
    ]
    fake_tracking = {
        f"SO-{p}{i}-0001": f"TRK-{p}{i}-0001" for p in ("A", "B", "C") for i in (1, 2, 3)
    }
    fake_cfg = {
        "api_style": "oms_v3", "page_size": 3, "batch_get_chunk": 2,
        "get_orders_path": "/openapi/v3/oms/order/list",
        "batch_get_path": "/openapi/v3/oms/order/item/batch-get",
        "access_key": "uji", "secret_key": "uji",
    }
    fake_state = {"list_calls": 0, "batch_calls": 0, "tick": 0.0}

    async def fake_ginee_request(cfg, path, payload):
        if path == fake_cfg["get_orders_path"]:
            idx = fake_state["list_calls"]
            fake_state["list_calls"] += 1
            fake_state["tick"] += 1.5
            page = fake_pages[idx] if idx < len(fake_pages) else []
            nxt = f"cursor-{idx + 1}" if idx + 1 < len(fake_pages) else None
            return 200, {"code": "SUCCESS", "data": {"orders": page, "nextCursor": nxt}}, "{}"
        fake_state["batch_calls"] += 1
        ids = [str(x) for x in (payload.get("orderIds") or [])]
        rows = [{
            "orderId": oid,
            "orderStatus": "READY_TO_SHIP",
            "logisticsInfos": [{"logisticsTrackingNumber": fake_tracking.get(oid, "")}],
            "items": [{"sku": "SKU-UJI", "qty": 1}],
        } for oid in ids]
        return 200, {"code": "SUCCESS", "data": rows}, "{}"

    async def fake_sku_map(gudang_id):
        return {}, ""

    async def fake_state_save_sync(*args, **kwargs):
        return None

    original = {
        "get_config": beta.get_config,
        "is_configured": beta.is_configured,
        "ginee_request": beta.ginee_request,
        "_fetch_sku_map": beta._fetch_sku_map,
        "_state_save_sync": beta._state_save_sync,
        "_now": beta._now,
    }
    beta.get_config = lambda: dict(fake_cfg)
    beta.is_configured = lambda cfg=None: True
    beta.ginee_request = fake_ginee_request
    beta._fetch_sku_map = fake_sku_map
    beta._state_save_sync = fake_state_save_sync
    beta._now = lambda: fake_state["tick"]
    try:
        # (a) ketemu di halaman 1 -> penyisiran berhenti, detail 1x batch-get
        resp = await client.post("/api/ginee-v3/lookup-orders", json={
            "mode": "live", "keywords": ["SN-A2-0001"], "status": "READY_TO_SHIP",
            "use_index": False, "max_orders": 100, "page_size": 3,
            "time_budget_seconds": 60,
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"lookup live palsu gagal: {job.get('error')}"
        res = job["result"]
        assert res["keywords_found"] == 1, res["keywords_found"]
        assert res["not_found"] == [] and res["unverified"] == []
        assert res["search_complete"] is True, res["search_complete"]
        assert fake_state["list_calls"] == 1, \
            f"harus berhenti setelah halaman 1, terpakai {fake_state['list_calls']} halaman"
        print(f"[16a] lookup live ketemu di halaman 1 -> list={fake_state['list_calls']} hal, "
              f"batch-get={fake_state['batch_calls']} panggilan")

        # (b) No. Resi ada di halaman 2 -> cocok lewat batch-get, berhenti awal
        fake_state.update(list_calls=0, batch_calls=0, tick=0.0)
        resp = await client.post("/api/ginee-v3/lookup-orders", json={
            "mode": "live", "keywords": ["TRK-B2-0001"], "status": "READY_TO_SHIP",
            "use_index": False, "max_orders": 100, "page_size": 3,
            "time_budget_seconds": 60,
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"lookup live (resi) gagal: {job.get('error')}"
        res = job["result"]
        assert res["keywords_found"] == 1, res["keywords_found"]
        assert res["not_found"] == [] and res["unverified"] == []
        assert fake_state["batch_calls"] == 3, \
            f"batch-get harus berhenti di chunk yang memuat TRK-B2: {fake_state['batch_calls']}"
        print(f"[16b] lookup live No. Resi -> list={fake_state['list_calls']} hal, "
              f"batch-get={fake_state['batch_calls']} panggilan (berhenti awal)")

        # (c) nomor tidak ada + batas waktu 3 dtk -> unverified, bukan not_found
        fake_state.update(list_calls=0, batch_calls=0, tick=0.0)
        resp = await client.post("/api/ginee-v3/lookup-orders", json={
            "mode": "live", "keywords": ["TIDAK-ADA-999"], "status": "READY_TO_SHIP",
            "use_index": False, "max_orders": 100, "page_size": 3,
            "time_budget_seconds": 3,
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"lookup live (budget) gagal: {job.get('error')}"
        res = job["result"]
        assert res["not_found"] == [], f"tidak boleh klaim tidak ditemukan: {res['not_found']}"
        assert res["unverified"] == ["TIDAK-ADA-999"], res["unverified"]
        assert res["budget_exceeded"] is True and res["search_complete"] is False, res
        assert fake_state["list_calls"] == 2, \
            f"penyisiran harus berhenti di batas waktu: {fake_state['list_calls']} halaman"
        assert fake_state["batch_calls"] == 0, \
            "batch-get tidak boleh jalan setelah waktu habis"
        print(f"[16c] lookup live nomor tidak ada -> list={fake_state['list_calls']} hal, "
              f"unverified={res['unverified']}, not_found={res['not_found']} (akurat & cepat)")
    finally:
        for name, value in original.items():
            setattr(beta, name, value)


async def _selftest_parallel_print() -> None:
    """[17] Cetak label OMS V3 paralel: beberapa order dicetak bersamaan.

    Dulu tiap order ditunggu bergantian (50 order ≈ 46–48 dtk/chunk → 1.765
    order ± 18 menit). Sekarang `print_concurrency` (default 4) order dicetak
    sekaligus dengan QPS tetap dijaga `_RateGate`. Ginee palsu: balas sukses
    setelah 0,1 dtk dan catat berapa panggilan yang berjalan bersamaan.
    """
    import routes.ginee_api_beta as beta

    fake_cfg = {
        "api_style": "oms_v3",
        "print_fast_awb_path": "/openapi/v3/oms/order/fast-print",
        "print_awb_path": "/openapi/v3/oms/order/print",
        "print_fast_document_type": "SHIPPING_LABEL",
        "print_document_type": "LABEL",
        "print_concurrency": 4,
    }
    state = {"in_flight": 0, "max_in_flight": 0, "calls": 0}

    async def fake_ginee_request(cfg, path, payload):
        state["calls"] += 1
        state["in_flight"] += 1
        state["max_in_flight"] = max(state["max_in_flight"], state["in_flight"])
        await asyncio.sleep(0.1)
        state["in_flight"] -= 1
        oid = payload.get("orderId")
        return 200, {"code": "SUCCESS", "data": {"pdfUrl": f"https://cdn.uji/{oid}.pdf"}}, "{}"

    original = beta.ginee_request
    beta.ginee_request = fake_ginee_request
    try:
        urls, source, labeled, failed = await beta._request_labels_oms(
            fake_cfg, [f"SO-PAR-{i:02d}" for i in range(8)]
        )
    finally:
        beta.ginee_request = original
    assert len(urls) == 8 and len(labeled) == 8 and not failed, (urls, labeled, failed)
    assert state["max_in_flight"] >= 2, (
        f"cetak label harus paralel, panggilan bersamaan maks {state['max_in_flight']}"
    )
    assert source.startswith("printFastAWB"), source
    print(f"[17] cetak label paralel -> {len(urls)} order, maks {state['max_in_flight']} "
          f"panggilan bersamaan ({state['calls']} panggilan)")


async def main() -> int:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://selftest", timeout=120.0) as client:
        # [0] Helper teks alasan + hint (tanpa memanggil Ginee)
        sample = (
            "SO1 -> printFastAWB: HTTP 200: PARAMETER_ERROR:Printing does not support custom "
            "templates. Please switch to the channel template | printAWB: HTTP 200: {}"
        )
        assert _short_label_reason(sample).startswith("PARAMETER_ERROR:Printing does not support")
        assert "manual" in _label_error_hint([sample], ["SHOPEE_ID"]), \
            "hint untuk channel Shopee harus menyebut cetak manual dari dashboard Ginee"
        assert "Upload PDF Label Manual" in _label_error_hint([sample], ["SHOPEE_ID"]), \
            "hint Shopee harus menunjuk tombol 'Upload PDF Label Manual' di halaman ini"
        assert "Template Label" in _label_error_hint([sample], ["TIKTOK_ID"]), \
            "hint non-Shopee harus menunjuk Ginee > Pengaturan Pesanan > Template Label"
        assert _label_error_hint(["printX: HTTP 500: boom"], ["SHOPEE_ID"]) == "", \
            "alasan non-template tidak boleh menghasilkan hint"
        assert "GINEE_DASHBOARD_TOKEN" in _label_error_hint([sample], ["SHOPEE_ID"]), \
            "hint Shopee harus menyebut token dashboard (order Shopee dialihkan otomatis)"
        dash_fail = (
            "Gagal cetak label lewat dashboard Ginee. Token sesi dashboard Ginee kadaluarsa "
            "atau ditolak (TOKEN_INVALID)."
        )
        assert "TOKEN_INVALID" in _label_error_hint([dash_fail], ["SHOPEE_ID"]), \
            "hint kegagalan dashboard harus menunjuk pembaruan GINEE_DASHBOARD_TOKEN"
        print("[0] helper _short_label_reason/_label_error_hint -> OK")

        # [0a] Routing channel: order Shopee -> jalur dashboard, channel lain -> Open API
        api_ids, dash_ids = _shopee_route_split(
            {
                "A": {"channel": "SHOPEE_ID"},
                "B": {"channel": "TIKTOK_ID"},
                "C": {"channel": "shopee_id"},
                "D": {},
                "E": {"channel": "LAZADA_ID"},
            },
            ["A", "B", "C", "D", "E"],
        )
        assert api_ids == ["B", "D", "E"], api_ids
        assert dash_ids == ["A", "C"], dash_ids
        print("[0a] routing Shopee -> dashboard / lain -> Open API -> OK")

        # [0b] Helper jalur dashboard Ginee (cetak label Shopee) — tanpa memanggil Ginee
        payload = build_dashboard_print_payload(["SO1", "SO2"])
        assert payload == {
            "docType": "SHIPPING_LABEL",
            "executeType": "SYNC",
            "orderIds": ["SO1", "SO2"],
        }, f"body order-print/create harus persis bentuk dashboard: {payload}"
        assert _strip_bearer("Bearer abc.def") == "abc.def"
        assert _strip_bearer("  abc.def  ") == "abc.def"
        assert _strip_bearer("") == ""
        print("[0b] helper payload dashboard Ginee -> OK")

        status = (await client.get("/api/ginee-v3/status")).json()
        print(f"[1] GET /status -> configured={status['configured']} auth_mode={status['auth_mode']}")
        dash = status.get("dashboard") or {}
        assert dash.get("configured") == bool(dash.get("token_set")), \
            "status.dashboard.configured harus cerminan token_set"
        assert dash.get("chunk_size", 0) >= 1, "chunk_size dashboard harus terisi"
        assert dash.get("print_path") == "/saas/order-print/create", dash.get("print_path")
        print(f"[1b] GET /status dashboard -> configured={dash.get('configured')} "
              f"chunk_size={dash.get('chunk_size')}")

        resp = await client.post("/api/ginee-v3/sync-orders", json={
            "mode": "mock",
            "mock_count": 130,
            "status": "READY_TO_SHIP",
            "max_orders": 5000,
            "gudang_id": "",
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"sync-orders gagal: {job.get('error')}"
        result = job["result"]
        session_id = result["session_id"]
        orders = result["orders"]
        print(f"[2] sync-orders  -> {result['total']} order, mapped={result['mapped']}, "
              f"with_rak={result['with_rak']}, session={session_id}")

        order_ids = [o["orderId"] for o in orders[:120]]

        resp = await client.post("/api/ginee-v3/fetch-labels", json={
            "session_id": session_id,
            "order_ids": order_ids,
            "mode": "mock",
            "chunk_size": 50,
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"fetch-labels gagal: {job.get('error')}"
        print(f"[3] fetch-labels -> chunks={job['result']['chunks']}, "
              f"covered={job['result']['orders_covered']}")

        # [3b] Jalur cadangan: upload PDF label manual (mis. label Shopee yang
        # dicetak dari dashboard Ginee karena API cetak menolak template custom).
        # Sesi terpisah supaya tidak mengubah hitungan batch di tahap [4].
        resp = await client.post("/api/ginee-v3/sync-orders", json={
            "mode": "mock",
            "mock_count": 4,
            "status": "READY_TO_SHIP",
            "max_orders": 5000,
            "gudang_id": "",
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"sync-orders (manual) gagal: {job.get('error')}"
        session_manual = job["result"]["session_id"]
        order_manual = job["result"]["orders"][0]
        manual_pdf = _build_mock_label_pdf([order_manual])
        resp = await client.post(
            "/api/ginee-v3/manual-labels",
            data={
                "session_id": session_manual,
                "order_ids": json.dumps([order_manual["orderId"]]),
                "mode": "mock",
            },
            files={"file": ("label-manual.pdf", manual_pdf, "application/pdf")},
        )
        resp.raise_for_status()
        uploaded = resp.json()
        assert uploaded["matched_orders"] == 1, f"upload manual tidak cocok: {uploaded}"
        assert uploaded["pages_matched"] == 1 and uploaded["unmatched_pages"] == 0, uploaded
        print(f"[3b] upload manual -> {uploaded['matched_orders']} order, "
              f"{uploaded['pages_matched']} halaman, tak cocok={uploaded['unmatched_pages']}")

        resp = await client.post("/api/ginee-v3/process-batches", json={
            "session_id": session_manual,
            "order_ids": [order_manual["orderId"]],
            "batch_size": 50,
            "mode": "mock",
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"process-batches (manual) gagal: {job.get('error')}"
        res_manual = job["result"]
        assert res_manual["total_orders_in_batches"] == 1, (
            "halaman hasil upload manual tidak dipakai di 'Proses & Buat Batch': "
            f"{res_manual['total_orders_in_batches']} resi"
        )
        print(f"[3c] batch dari upload manual -> batches={res_manual['total_batches']}, "
              f"resi={res_manual['total_orders_in_batches']}, halaman={res_manual['total_pages']}")

        resp = await client.post("/api/ginee-v3/process-batches", json={
            "session_id": session_id,
            "order_ids": order_ids,
            "batch_size": 50,
            "mode": "mock",
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"process-batches gagal: {job.get('error')}"
        result = job["result"]
        batches = result["batches"]
        print(f"[4] process-batches -> batches={result['total_batches']}, "
              f"pages={result['total_pages']}, missing={result['missing_label_count']}")
        for batch in batches:
            print(f"      {batch['filename']} | {batch['count']} resi | {batch['pages']} hal | "
                  f"rak {batch['rak_from'] or '-'} -> {batch['rak_to'] or '-'}")
        assert result["total_batches"] == 3, "120 resi / 50 per batch harus jadi 3 file"
        assert result["total_pages"] == 120, "total halaman harus sama dengan jumlah resi"

        zip_resp = await client.get(result["zip_url"])
        zip_resp.raise_for_status()
        assert zip_resp.content[:2] == b"PK", "ZIP tidak valid"
        print(f"[5] GET {result['zip_url']} -> {len(zip_resp.content):,} bytes (ZIP OK)")

        pdf_resp = await client.get(batches[0]["url"])
        pdf_resp.raise_for_status()
        assert pdf_resp.content[:5] == b"%PDF-", "File batch bukan PDF"
        print(f"[6] GET {batches[0]['url']} -> {len(pdf_resp.content):,} bytes (PDF OK)")

        inline_resp = await client.get(batches[0]["url"] + "?inline=1")
        inline_resp.raise_for_status()
        assert b"inline" in inline_resp.headers.get("content-disposition", "").encode()
        print(f"[7] preview inline  -> content-disposition="
              f"{inline_resp.headers.get('content-disposition')}")

        logs = job["logs"]
        print(f"[8] log terakhir   -> {logs[-1]['msg'] if logs else '-'}")

        hist = (await client.get("/api/ginee-v3/history?limit=5")).json()
        note = (hist.get("message") or "ok")[:90]
        print(f"[9] GET /history   -> configured={hist.get('configured')}, "
              f"items={len(hist.get('items') or [])}, note={note}")

        detail_resp = await client.get(f"/api/ginee-v3/history/{session_id}")
        if detail_resp.status_code == 200:
            detail = detail_resp.json()
            saved = detail.get("orders") or []
            idx = sorted({o.get("batch_index") for o in saved
                          if o.get("batch_index") is not None})
            print(f"[10] GET /history/{session_id} -> orders={len(saved)}, batch_index={idx}, "
                  f"status={detail['session'].get('status')}")
            assert len(saved) == len(orders), "jumlah order di riwayat harus sama dengan sesi"
            assert idx == [1, 2, 3], "batch_index hasil Proses Batch harus 1..3"
        else:
            print(f"[10] GET /history/{session_id} -> HTTP {detail_resp.status_code} "
                  f"(state store belum siap, dilewati)")

        # ------------------------------------------------------------------
        # Job lookup (mode simulasi): cari dari daftar No. Pesanan / No. Resi
        # ------------------------------------------------------------------
        resp = await client.post("/api/ginee-v3/lookup-orders", json={
            "mode": "mock",
            "raw_text": "INV/2026/000001\n26122703C71R2Q, SPXID06557357147C",
            "auto_labels": True,
            "batch_size": 50,
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"lookup-orders gagal: {job.get('error')}"
        result = job["result"]
        print(f"[11] lookup-orders -> {result['matched_count']}/{result['keywords_total']} "
              f"nomor ketemu, tidak ditemukan={len(result['not_found'])}, "
              f"sesi={result['session_id']}")
        assert result["keywords_total"] == 3, "3 kata kunci harus terbaca dari raw_text"
        assert result["matched_count"] == 3, "semua kata kunci harus ketemu di mode mock"
        assert not result["not_found"], "tidak boleh ada yang tidak ditemukan di mode mock"
        for row in result["results"]:
            assert row["labelPrintStatus"] in ("PRINTED", "NOT_PRINTED"), \
                "status cetak label harus terisi"
        batch_result = result["batch_result"]
        assert batch_result, "auto_labels harus menghasilkan batch PDF"
        assert batch_result["total_pages"] == 3, "3 nomor = 3 halaman label"
        assert not result["label_error"], f"label_error: {result['label_error']}"
        assert result["label_result"].get("failed_count") == 0, \
            "mode simulasi tidak boleh ada order yang ditolak Ginee"
        assert "missing_label_hint" in batch_result, "batch_result harus memuat missing_label_hint"
        assert all("reason" in row for row in batch_result["missing_label_orders"]), \
            "setiap baris missing_label_orders harus punya field reason"

        zip_resp = await client.get(batch_result["zip_url"])
        zip_resp.raise_for_status()
        assert zip_resp.content[:2] == b"PK", "ZIP hasil lookup tidak valid"
        print(f"[12] lookup ZIP    -> {len(zip_resp.content):,} bytes, "
              f"{batch_result['total_batches']} batch / {batch_result['total_pages']} halaman")

        resp = await client.post("/api/ginee-v3/lookup-orders", json={"mode": "mock", "keywords": []})
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "error", "daftar kosong harus ditolak"
        print(f"[13] lookup kosong -> ditolak: {str(job.get('error'))[:60]}")

        # ------------------------------------------------------------------
        # Import Excel (batch per sheet) + hasil pencarian yang belum
        # terverifikasi (batas waktu) — diuji di mode simulasi.
        # ------------------------------------------------------------------
        excel_batches = [
            {"name": "Batch 1 (3 Resi - 4 SKU)", "number": 1,
             "keywords": ["INV/2026/000101", "INV/2026/000102", "INV/2026/000103"]},
            {"name": "Batch 2 (2 Resi - 3 SKU)", "number": 2,
             "keywords": ["INV/2026/000104", "INV/2026/000105"]},
            {"name": "Batch 3 (4 Resi - 6 SKU)", "number": 3,
             "keywords": ["INV/2026/000106", "INV/2026/000107",
                          "INV/2026/000108", "INV/2026/000109"]},
        ]
        resp = await client.post("/api/ginee-v3/lookup-orders", json={
            "mode": "mock",
            "batches": excel_batches,
            "auto_labels": True,
            "batch_size": 50,      # harus DIABAIKAN: batch ikut sheet Excel
            "time_budget_seconds": 90,
        })
        resp.raise_for_status()
        job = await _wait_job(client, resp.json()["job_id"])
        assert job["status"] == "done", f"lookup excel gagal: {job.get('error')}"
        result = job["result"]
        assert result["keywords_total"] == 9, result["keywords_total"]
        assert result["keywords_found"] == 9, result["keywords_found"]
        assert result["search_complete"] is True and result["budget_exceeded"] is False
        assert result["not_found"] == [] and result["unverified"] == []
        assert all(row["batch"] for row in result["results"]), \
            "tiap baris hasil harus tahu batch Excel-nya"
        summary = {s["name"]: s for s in result["batch_summary"]}
        assert summary["Batch 1 (3 Resi - 4 SKU)"]["total"] == 3, summary
        assert summary["Batch 2 (2 Resi - 3 SKU)"]["found"] == 2, summary
        batch_result = result["batch_result"]
        assert batch_result, "auto_labels dari import Excel harus menghasilkan batch"
        assert batch_result["batch_mode"] == "excel", batch_result.get("batch_mode")
        assert batch_result["total_batches"] == 3, batch_result["total_batches"]
        counts = [b["count"] for b in batch_result["batches"]]
        assert counts == [3, 2, 4], f"jumlah resi per batch harus ikut Excel: {counts}"
        names = [b["name"] for b in batch_result["batches"]]
        assert names == [b["name"] for b in excel_batches], names
        assert batch_result["total_pages"] == 9, batch_result["total_pages"]
        print(f"[13a] import excel -> 9 resi / 3 batch {counts}, "
              f"batch_mode={batch_result['batch_mode']}")

        # Pengelompokan order -> batch Excel: urutan ikut kolom A, dan order di
        # luar Excel masuk grup "Tanpa Batch" (tidak ada resi yang hilang).
        grouped = _group_orders_for_import_batches(
            [
                {"orderId": "O3", "orderSn": "", "trackingNumber": "INV/2026/000103"},
                {"orderId": "O1", "orderSn": "", "trackingNumber": "INV/2026/000101"},
                {"orderId": "O9", "orderSn": "", "trackingNumber": "RESI-DI-LUAR-EXCEL"},
            ],
            [
                {"name": "Batch 1", "number": 1,
                 "keys": ["INV2026000101", "INV2026000102", "INV2026000103"]},
            ],
        )
        assert [g["name"] for g in grouped] == ["Batch 1", "Tanpa Batch (tidak ada di Excel)"], grouped
        assert [o["orderId"] for o in grouped[0]["orders"]] == ["O1", "O3"], grouped[0]["orders"]
        assert grouped[1]["orders"][0]["orderId"] == "O9"
        print("[13b] _group_orders_for_import_batches -> urutan kolom A + grup Tanpa Batch OK")

        # [16] lookup mode LIVE dengan Ginee palsu: berhenti awal + batas waktu
        await _selftest_live_fake(client)

        # [17] cetak label OMS V3 paralel (bukan satu-persatu)
        await _selftest_parallel_print()

        # ------------------------------------------------------------------
        # Index pesanan aktif (dimatikan di self-test; endpoint tetap diuji)
        # ------------------------------------------------------------------
        idx_status = (await client.get("/api/ginee-v3/index/status")).json()
        print(f"[14] GET /index/status -> enabled={idx_status.get('enabled')}, "
              f"total={idx_status.get('total')}, active={idx_status.get('active')}, "
              f"by_status={idx_status.get('by_status')}")
        assert idx_status.get("enabled") is False, "GINEE_INDEX_ENABLED=0 harus terbaca"

        reset = await client.post("/api/ginee-v3/index/reset", json={})
        reset.raise_for_status()
        print(f"[15] POST /index/reset  -> {reset.json().get('message')}")

        print("\nSEMUA TAHAP SELF-TEST BERHASIL.")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
