"""
Self-test end-to-end (mode SIMULASI) untuk fitur "Ginee API Sync (Beta)".

Jalankan dari root project:
    python routes/_selftest_ginee_beta.py

Tidak memanggil Ginee (tidak butuh kredensial). Hanya menguji pipeline:
sync-orders (mock) -> process-batches (mock) -> unduh ZIP + 1 file batch.
"""

from __future__ import annotations

import asyncio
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

from routes.ginee_api_beta import router  # noqa: E402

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


async def main() -> int:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://selftest", timeout=120.0) as client:
        status = (await client.get("/api/ginee-v3/status")).json()
        print(f"[1] GET /status -> configured={status['configured']} auth_mode={status['auth_mode']}")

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
