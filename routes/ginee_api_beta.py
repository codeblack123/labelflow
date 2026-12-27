"""
Router TERISOLASI untuk fitur "Ginee API Sync (Beta)".

Semua endpoint berada di prefix /api/ginee-v3 dan hanya dipanggil oleh
komponen frontend `src/features/ginee-api-beta/`.

Alur kerja (default GINEE_API_STYLE=oms_v3, sesuai daftar izin API akun):
  1. POST /sync-orders     -> tarik pesanan dari Ginee:
                              * oms_v3    : GetOrders V3 POST /openapi/v3/oms/order/list
                                            (createSince/createTo + size + nextCursor)
                                            lalu GetOrder V3 POST /openapi/v3/oms/order/item/batch-get
                                            per 100 orderId untuk SKU + nomor resi.
                              * doc_v2    : ListOrder resmi POST /openapi/order/v2/list-order
                              * legacy_v3 : GetOrders lama POST /openapi/order/v3/getOrders
                              atau dari generator Mock (mode simulasi). Hasil disimpan
                              di memori (session) + mapping SKU -> ID Internal ->
                              Nomor Rak dari Supabase.
  2. POST /fetch-labels    -> minta Ginee mencetak label per chunk orderIds:
                              * oms_v3    : PrintFastAWB V3 POST /openapi/v3/oms/order/fast-print
                                            (1 orderId, documentType SHIPPING_LABEL, QPS 20)
                                            dengan fallback PrintAWB V3
                                            POST /openapi/v3/oms/order/print
                                            (documentType LABEL/PACKAGE, QPS 5).
                              * doc_v2    : PrintOrder POST /openapi/order/v1/print
  3. POST /process-batches -> unduh PDF label, cocokkan tiap halaman dengan
                              order (via AWB/Order SN/Order ID di teks halaman),
                              urutkan berdasarkan Zona/Nomor Rak, potong per
                              N resi (default 50) lalu bungkus jadi ZIP.
  4. POST /lookup-orders   -> cari pesanan dari daftar No. Pesanan marketplace /
                              No. Resi (AWB) / Order ID Ginee — satuan atau
                              massal (mis. 50 nomor). Melaporkan status pesanan +
                              status cetak label (PRINTED / NOT_PRINTED) per
                              nomor, membuat sesi baru, dan dengan `auto_labels`
                              langsung mencetak label + batch PDF.
  5. GET  /jobs/{job_id}   -> progress + log live.
  6. GET  /batches/{sid}/zip dan /batches/{sid}/{index} -> unduh hasil.
  7. Riwayat sinkronisasi (opsional) ditulis ke Supabase VPS lewat
     GINEE_STATE_SUPABASE_URL / GINEE_STATE_SUPABASE_KEY (lihat
     `setup_ginee_sync_tables.sql`) dan bisa dibaca lewat GET /history.

Menghapus fitur ini = hapus folder `routes/` dan `src/features/ginee-api-beta/`.
main.py hanya memuat router ini di dalam blok try/except, jadi aplikasi tetap
jalan normal walau folder `routes/` dihapus.
"""

from __future__ import annotations

import asyncio
import math
import os
import random
import re
import shutil
import tempfile
import time
import uuid
import zipfile
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .ginee_v3_client import (
    AUTH_MODES,
    build_list_order_payload,
    build_oms_batch_get_payload,
    build_oms_fast_print_payload,
    build_oms_list_order_payload,
    build_oms_print_payload,
    build_orders_payload,
    build_print_awb_payload,
    build_print_order_payload,
    collect_pdf_urls,
    describe_error,
    extract_next_cursor,
    extract_orders_page,
    get_config,
    ginee_request,
    is_configured,
    load_local_env,
    looks_like_success,
    mask_secret,
    ms_to_iso_utc,
    normalize_order,
)

router = APIRouter(prefix="/api/ginee-v3", tags=["Ginee API Sync (Beta)"])

# ---------------------------------------------------------------------------
# State di memori (cukup untuk 1 proses backend / 1 operator)
# ---------------------------------------------------------------------------
_JOBS: Dict[str, dict] = {}
_SESSIONS: Dict[str, dict] = {}
_SESSION_TTL_SECONDS = 3 * 60 * 60   # sesi & job otomatis dibersihkan setelah 3 jam
_MAX_JOB_LOG = 500

_ALNUM_RE = re.compile(r"[^A-Z0-9]")


# ---------------------------------------------------------------------------
# Util umum
# ---------------------------------------------------------------------------
def _now() -> float:
    return time.time()


def _norm_sku(value: Any) -> str:
    """Normalisasi SKU (sama seperti normalize_sku di main.py)."""
    if value is None:
        return ""
    return _ALNUM_RE.sub("", str(value).upper())


def _norm_text(value: Any) -> str:
    return _ALNUM_RE.sub("", str(value or "").upper())


def _natural_key(value: Any) -> List[Any]:
    parts = re.split(r"(\d+)", str(value or "").strip().upper())
    return [int(p) if p.isdigit() else p for p in parts]


def _rak_sort_key(order: dict) -> Tuple[Any, ...]:
    """Urutkan berdasarkan Zona/Nomor Rak, lalu ID Internal, lalu Order SN."""
    rak = (order.get("rak") or "").strip()
    return (
        0 if rak else 1,
        _natural_key(rak),
        _natural_key(order.get("internal_id") or ""),
        str(order.get("orderSn") or ""),
    )


def _output_root() -> str:
    return os.path.join(tempfile.gettempdir(), "labelflow_ginee_beta")


def _require_session(session_id: str) -> dict:
    session = _SESSIONS.get(str(session_id or ""))
    if not session:
        raise HTTPException(404, "Sesi tidak ditemukan atau sudah kedaluwarsa. Jalankan Sinkronkan Pesanan lagi.")
    return session


def _prune_state() -> None:
    cutoff = _now() - _SESSION_TTL_SECONDS
    for sid in list(_SESSIONS.keys()):
        if _SESSIONS[sid].get("created", 0) < cutoff:
            out_dir = _SESSIONS[sid].get("output_dir")
            if out_dir and os.path.isdir(out_dir):
                shutil.rmtree(out_dir, ignore_errors=True)
            _SESSIONS.pop(sid, None)
    for jid in list(_JOBS.keys()):
        if _JOBS[jid].get("created", 0) < cutoff:
            _JOBS.pop(jid, None)


# ---------------------------------------------------------------------------
# Job & progress (background task in-process)
# ---------------------------------------------------------------------------
def _job_log(job: dict, message: str, level: str = "info") -> None:
    job["logs"].append({"t": time.strftime("%H:%M:%S"), "level": level, "msg": str(message)})
    if len(job["logs"]) > _MAX_JOB_LOG:
        del job["logs"][: len(job["logs"]) - _MAX_JOB_LOG]
    print(f"[GINEE BETA] {message}")


def _job_progress(job: dict, pct: float, stage: Optional[str] = None) -> None:
    try:
        job["progress"] = max(0, min(100, int(round(pct))))
    except Exception:
        pass
    if stage is not None:
        job["stage"] = str(stage)


def _start_job(kind: str, session_id: Optional[str], runner) -> dict:
    """Buat job baru dan jalankan `runner(job)` sebagai asyncio task."""
    job: dict = {
        "id": uuid.uuid4().hex[:12],
        "kind": kind,
        "session_id": session_id,
        "status": "queued",
        "progress": 0,
        "stage": "Menunggu...",
        "logs": [],
        "result": None,
        "error": None,
        "created": _now(),
        "finished": None,
    }
    _JOBS[job["id"]] = job

    async def _wrapper() -> None:
        job["status"] = "running"
        started = time.time()
        try:
            job["result"] = await runner(job)
            job["status"] = "done"
            job["progress"] = 100
            job["stage"] = "Selesai"
            _job_log(job, f"Selesai dalam {time.time() - started:.1f} detik.", "ok")
        except HTTPException as exc:
            job["status"] = "error"
            job["error"] = str(exc.detail)
            job["stage"] = "Gagal"
            _job_log(job, f"GAGAL: {exc.detail}", "error")
        except Exception as exc:  # pragma: no cover - defensif
            import traceback
            traceback.print_exc()
            job["status"] = "error"
            job["error"] = f"{type(exc).__name__}: {exc}"
            job["stage"] = "Gagal"
            _job_log(job, f"GAGAL: {exc}", "error")
        finally:
            job["finished"] = _now()

    asyncio.create_task(_wrapper())
    return job


# ---------------------------------------------------------------------------
# Mapping SKU -> ID Internal -> Nomor Rak (Supabase, milik aplikasi sendiri)
# ---------------------------------------------------------------------------
def _supabase_creds() -> Tuple[str, str]:
    """Ambil kredensial Supabase dari modul main (dipakai ulang, bukan disalin)."""
    try:
        import main as _main  # sudah ada di sys.modules saat server berjalan
        url = str(getattr(_main, "SUPABASE_URL", "") or "").rstrip("/")
        key = str(getattr(_main, "SUPABASE_KEY", "") or "")
        if url and key:
            return url, key
    except Exception:
        pass
    return (os.getenv("GINEE_SUPABASE_URL") or "").rstrip("/"), os.getenv("GINEE_SUPABASE_KEY") or ""


async def _fetch_sku_map(gudang_id: str) -> Tuple[Dict[str, dict], str]:
    """Muat mapping SKU (per gudang aktif) -> {sku_normal: {internal_id, rak, sku}}."""
    url, key = _supabase_creds()
    if not url or not key:
        return {}, "Kredensial Supabase tidak ditemukan — mapping SKU dilewati."
    gid = (gudang_id or "").strip()
    headers = {"apikey": key, "Authorization": f"Bearer {key}"}
    out: Dict[str, dict] = {}
    offset = 0
    chunk = 1000
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            while True:
                params: Dict[str, Any] = {
                    "select": "custom_id,sku,rak,gudang_id",
                    "limit": chunk,
                    "offset": offset,
                    "order": "custom_id.asc",
                }
                if gid:
                    params["gudang_id"] = f"eq.{gid}"
                resp = await client.get(f"{url}/rest/v1/sku_mappings", headers=headers, params=params)
                if resp.status_code >= 400:
                    return out, f"Gagal ambil mapping SKU (HTTP {resp.status_code}): {resp.text[:200]}"
                data = resp.json()
                if not isinstance(data, list) or not data:
                    break
                for row in data:
                    nsku = _norm_sku(row.get("sku"))
                    if not nsku:
                        continue
                    out[nsku] = {
                        "internal_id": str(row.get("custom_id") or "").strip(),
                        "rak": str(row.get("rak") or "").strip(),
                        "sku": str(row.get("sku") or ""),
                    }
                offset += chunk
                if len(data) < chunk or offset > 300000:
                    break
    except HTTPException:
        raise
    except Exception as exc:
        return out, f"Gagal ambil mapping SKU: {exc}"
    label = f" (gudang {gid})" if gid else " (semua gudang)"
    return out, f"{len(out):,} mapping SKU dimuat{label}."


# ---------------------------------------------------------------------------
# Riwayat sinkronisasi -> Supabase VPS (tabel ginee_beta_sync_sessions / _orders)
# Prefix `ginee_beta_` dipakai supaya tidak bentrok dengan tabel Ginee milik
# project lain di VPS yang sama (ginee_orders, ginee_outbounds, dll).
# Kredensial dibaca dari `.env.ginee`:
#   GINEE_STATE_SUPABASE_URL  (mis. https://<vps-supabase>)
#   GINEE_STATE_SUPABASE_KEY  (anon key VPS)
# Kalau tidak diisi / gagal, sinkronisasi tetap jalan (hanya tidak ada riwayat).
# ---------------------------------------------------------------------------
STATE_SESSIONS_TABLE = "ginee_beta_sync_sessions"
STATE_ORDERS_TABLE = "ginee_beta_sync_orders"
_STATE_CHUNK = 500


def _state_creds() -> Tuple[str, str]:
    """Kredensial Supabase VPS khusus tabel riwayat Ginee."""
    load_local_env()
    url = (os.getenv("GINEE_STATE_SUPABASE_URL") or "").strip().rstrip("/")
    key = (os.getenv("GINEE_STATE_SUPABASE_KEY") or "").strip()
    return url, key


def _state_now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def _state_request(
    method: str,
    path: str,
    *,
    params: Optional[Dict[str, str]] = None,
    body: Any = None,
    prefer: Optional[str] = None,
) -> Tuple[bool, Any, str]:
    """Panggil PostgREST Supabase VPS. Return (ok, data, pesan_error)."""
    url, key = _state_creds()
    if not url or not key:
        return False, None, (
            "State store belum dikonfigurasi "
            "(GINEE_STATE_SUPABASE_URL / GINEE_STATE_SUPABASE_KEY di .env.ginee)."
        )
    headers = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    try:
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.request(
                method,
                f"{url}/rest/v1/{path}",
                headers=headers,
                params=params or None,
                json=body,
            )
    except Exception as exc:
        return False, None, f"State store tidak bisa dihubungi: {exc}"
    if resp.status_code >= 400:
        return False, None, f"State store HTTP {resp.status_code}: {resp.text[:200]}"
    data: Any = None
    if resp.text:
        try:
            data = resp.json()
        except Exception:
            data = resp.text
    return True, data, ""


def _session_row(
    session_id: str,
    req: "SyncOrdersRequest",
    *,
    total: int,
    reported_total: Optional[int],
    pages_fetched: int,
    mapped: int,
    with_rak: int,
    with_tracking: int,
    sku_map_size: int,
) -> dict:
    return {
        "session_id": session_id,
        "mode": (req.mode or "live").strip().lower(),
        "status_name": req.status or "",
        "date_from": req.date_from or "",
        "date_to": req.date_to or "",
        "gudang_id": req.gudang_id or "",
        "total_orders": int(total or 0),
        "reported_total": int(reported_total) if reported_total else None,
        "pages_fetched": int(pages_fetched or 0),
        "mapped": int(mapped or 0),
        "with_rak": int(with_rak or 0),
        "with_tracking": int(with_tracking or 0),
        "sku_map_size": int(sku_map_size or 0),
        "status": "synced",
        "batches": [],
        "updated_at": _state_now(),
    }


def _order_rows(
    session_id: str,
    orders: List[dict],
    batch_map: Optional[Dict[str, int]] = None,
) -> List[dict]:
    rows: List[dict] = []
    stamp = _state_now()
    for order in orders:
        oid = str(order.get("orderId") or "")
        if not oid:
            continue
        rows.append({
            "session_id": session_id,
            "order_id": oid,
            "order_sn": str(order.get("orderSn") or ""),
            "status": str(order.get("status") or ""),
            "courier": str(order.get("courier") or ""),
            "shop_name": str(order.get("shopName") or ""),
            "tracking_number": str(order.get("trackingNumber") or ""),
            "sku": str(order.get("skus") or ""),
            "internal_id": str(order.get("internal_id") or ""),
            "rak": str(order.get("rak") or ""),
            "qty_total": int(order.get("qty_total") or 0),
            "mapped": bool(order.get("mapped")),
            "batch_index": (batch_map or {}).get(oid),
            "raw": order,
            "updated_at": stamp,
        })
    return rows


async def _state_save_orders(
    session_id: str,
    orders: List[dict],
    batch_map: Optional[Dict[str, int]] = None,
) -> Tuple[int, str]:
    """Upsert pesanan ke Supabase VPS per 500 baris. Return (jumlah_tersimpan, error)."""
    rows = _order_rows(session_id, orders, batch_map)
    saved = 0
    for start in range(0, len(rows), _STATE_CHUNK):
        chunk = rows[start:start + _STATE_CHUNK]
        ok, _, err = await _state_request(
            "POST", STATE_ORDERS_TABLE,
            params={"on_conflict": "session_id,order_id"},
            body=chunk,
            prefer="resolution=merge-duplicates,return=minimal",
        )
        if not ok:
            return saved, err
        saved += len(chunk)
    return saved, ""


async def _state_save_sync(
    job: dict,
    session_id: str,
    req: "SyncOrdersRequest",
    orders: List[dict],
    *,
    total: int,
    reported_total: Optional[int],
    pages_fetched: int,
    mapped: int,
    with_rak: int,
    with_tracking: int,
    sku_map_size: int,
) -> None:
    """Best-effort simpan sesi + pesanan hasil sync. Tidak pernah raise."""
    try:
        if not all(_state_creds()):
            _job_log(job, "Riwayat sinkronisasi dilewati (state store belum diset).", "info")
            return
        row = _session_row(
            session_id, req,
            total=total, reported_total=reported_total, pages_fetched=pages_fetched,
            mapped=mapped, with_rak=with_rak, with_tracking=with_tracking,
            sku_map_size=sku_map_size,
        )
        ok, _, err = await _state_request(
            "POST", STATE_SESSIONS_TABLE,
            params={"on_conflict": "session_id"},
            body=[row],
            prefer="resolution=merge-duplicates,return=minimal",
        )
        if not ok:
            _job_log(job, f"Riwayat sesi tidak tersimpan: {err}", "warn")
            return
        saved, err = await _state_save_orders(session_id, orders)
        if err:
            _job_log(job, f"Riwayat pesanan berhenti di {saved:,} baris: {err}", "warn")
        else:
            _job_log(job, f"Riwayat sinkronisasi tersimpan di Supabase ({saved:,} pesanan).", "ok")
    except Exception as exc:  # pragma: no cover - defensif
        _job_log(job, f"Gagal menulis riwayat sinkronisasi: {exc}", "warn")


async def _state_mark(
    job: dict,
    session_id: str,
    status: str,
    batches: Optional[List[dict]] = None,
) -> None:
    """Update status sesi (labeled / batched) + ringkasan batch di Supabase VPS."""
    try:
        if not all(_state_creds()):
            return
        payload: Dict[str, Any] = {"status": status, "updated_at": _state_now()}
        if batches is not None:
            payload["batches"] = batches
        ok, _, err = await _state_request(
            "PATCH", STATE_SESSIONS_TABLE,
            params={"session_id": f"eq.{session_id}"},
            body=payload,
            prefer="return=minimal",
        )
        if not ok:
            _job_log(job, f"Gagal memperbarui riwayat sesi: {err}", "warn")
    except Exception as exc:  # pragma: no cover - defensif
        _job_log(job, f"Gagal memperbarui riwayat sesi: {exc}", "warn")


async def _state_save_batches(job: dict, session: dict) -> None:
    """Simpan ringkasan batch + batch_index tiap pesanan ke Supabase VPS."""
    try:
        if not all(_state_creds()):
            return
        session_id = str(session.get("id") or "")
        batches: List[dict] = list(session.get("batches") or [])
        batch_map: Dict[str, int] = {}
        for batch in batches:
            for oid in batch.get("order_ids") or []:
                batch_map[str(oid)] = int(batch.get("index") or 0)
        await _state_mark(job, session_id, "batched", batches)
        orders = list((session.get("orders") or {}).values())
        if orders:
            saved, err = await _state_save_orders(session_id, orders, batch_map)
            if err:
                _job_log(job, f"Batch index tidak tersimpan penuh ({saved:,} baris): {err}", "warn")
            else:
                _job_log(job, f"Ringkasan {len(batches)} batch tersimpan di Supabase.", "ok")
    except Exception as exc:  # pragma: no cover - defensif
        _job_log(job, f"Gagal menyimpan ringkasan batch: {exc}", "warn")


def _apply_mapping(orders: List[dict], sku_map: Dict[str, dict]) -> None:
    for order in orders:
        ids: List[str] = []
        raks: List[str] = []
        skus: List[str] = []
        for item in order.get("items") or []:
            raw_sku = str(item.get("sku") or "")
            if raw_sku:
                skus.append(raw_sku)
            hit = sku_map.get(_norm_sku(raw_sku))
            if not hit:
                continue
            internal_id = hit.get("internal_id") or ""
            rak = hit.get("rak") or ""
            if internal_id and internal_id not in ids:
                ids.append(internal_id)
            if rak and rak not in raks:
                raks.append(rak)
        order["internal_ids"] = ids
        order["rak_list"] = raks
        order["internal_id"] = ids[0] if ids else ""
        order["rak"] = raks[0] if raks else ""
        order["skus"] = ", ".join(skus)
        order["qty_total"] = sum(int(item.get("qty") or 0) for item in (order.get("items") or []))
        order["mapped"] = bool(ids or raks)


# ---------------------------------------------------------------------------
# Mode Mock / Simulasi (tanpa kredensial Ginee, tetap lewat pipeline yang sama)
# ---------------------------------------------------------------------------
_MOCK_COURIERS = [
    ("SPX Express", "SPX"),
    ("JNE Reguler", "JNE"),
    ("J&T Express", "JP"),
    ("SiCepat REG", "004"),
    ("AnterAja", "AJ"),
]
_MOCK_SHOPS = [
    "Toko Berkah Jaya", "Sejahtera Store", "Maju Bersama Official",
    "Aneka Jaya Mart", "Sentosa Retail",
]
_MOCK_NOTES = ["", "", "", "Tolong bubble wrap", "Jangan dilipat", "Cek lagi sebelum kirim"]


def _mock_orders(
    count: int,
    sku_map: Dict[str, dict],
    status: Optional[str] = None,
) -> List[dict]:
    """Buat pesanan dummy. SKU diambil dari mapping nyata (jika ada)."""
    rnd = random.Random()
    if sku_map:
        pool = [str(v.get("sku") or k) for k, v in sku_map.items()]
    else:
        pool = [f"MOCK-SKU-{i:04d}" for i in range(1, 41)]
    base = 200000000000 + rnd.randint(0, 99999999)
    year = datetime.now().year
    orders: List[dict] = []
    for i in range(count):
        courier_name, prefix = rnd.choice(_MOCK_COURIERS)
        n_items = 1 if rnd.random() < 0.75 else 2
        items = []
        for _ in range(n_items):
            sku = rnd.choice(pool)
            items.append({
                "sku": sku,
                "name": f"Produk {sku}",
                "qty": rnd.choice([1, 1, 1, 2, 3]),
            })
        printed = rnd.random() < 0.5
        orders.append({
            "orderId": str(base + i),
            "orderSn": f"INV/{year}/{i + 1:06d}",
            "trackingNumber": f"{prefix}{rnd.randint(1000000000, 9999999999)}",
            "courier": courier_name,
            "shopName": rnd.choice(_MOCK_SHOPS),
            "status": status or "READY_TO_SHIP",
            "note": rnd.choice(_MOCK_NOTES),
            "items": items,
            "channel": rnd.choice(["SHOPEE_ID", "TIKTOK_ID"]),
            "externalOrderSn": f"INV/{year}/{i + 1:06d}",
            "packageId": f"OFG{base + i}",
            "labelPrintStatus": "PRINTED" if printed else "NOT_PRINTED",
            "labelPrintTime": "2026-12-27T02:31:36.622Z" if printed else "",
        })
    return orders


def _mock_lookup_orders(
    keywords: List[str],
    sku_map: Dict[str, dict],
) -> List[dict]:
    """Pesanan dummy untuk job lookup mode SIMULASI: satu pesanan per kata kunci."""
    rnd = random.Random()
    if sku_map:
        pool = [str(v.get("sku") or k) for k, v in sku_map.items()]
    else:
        pool = [f"MOCK-SKU-{i:04d}" for i in range(1, 41)]
    base = 300000000000 + rnd.randint(0, 99999999)
    orders: List[dict] = []
    for i, keyword in enumerate(keywords):
        courier_name, prefix = rnd.choice(_MOCK_COURIERS)
        sku = rnd.choice(pool)
        printed = rnd.random() < 0.5
        orders.append({
            "orderId": str(base + i),
            "orderSn": str(keyword),
            "trackingNumber": f"{prefix}{rnd.randint(1000000000, 9999999999)}",
            "courier": courier_name,
            "shopName": rnd.choice(_MOCK_SHOPS),
            "status": rnd.choice(["READY_TO_SHIP", "READY_TO_SHIP", "SHIPPING"]),
            "note": rnd.choice(_MOCK_NOTES),
            "items": [{"sku": sku, "name": f"Produk {sku}", "qty": rnd.choice([1, 1, 2])}],
            "channel": rnd.choice(["SHOPEE_ID", "TIKTOK_ID"]),
            "externalOrderSn": str(keyword),
            "packageId": f"OFG{base + i}",
            "labelPrintStatus": "PRINTED" if printed else "NOT_PRINTED",
            "labelPrintTime": "2026-12-27T02:31:36.622Z" if printed else "",
        })
    return orders


def _ascii(value: Any) -> str:
    return str(value or "").encode("ascii", "replace").decode("ascii")


def _build_mock_label_pdf(orders: List[dict]) -> bytes:
    """Buat PDF label simulasi: 1 halaman per order, berisi AWB & Order SN."""
    doc = fitz.open()
    try:
        for order in orders:
            page = doc.new_page(width=420, height=595)
            lines = [
                "MOCK SHIPPING LABEL (SIMULASI)",
                f"AWB: {order.get('trackingNumber') or '-'}",
                f"ORDER SN: {order.get('orderSn') or '-'}",
                f"ORDER ID: {order.get('orderId') or '-'}",
                f"COURIER: {order.get('courier') or '-'}",
                f"SKU: {order.get('skus') or '-'}",
                f"RAK: {order.get('rak') or '-'}",
            ]
            y = 60
            for idx, text in enumerate(lines):
                page.insert_text((36, y), _ascii(text), fontsize=14 if idx == 0 else 11)
                y += 26
        return doc.tobytes()
    finally:
        doc.close()


# ---------------------------------------------------------------------------
# Pencocokan halaman PDF label <-> data order
# ---------------------------------------------------------------------------
def _order_match_keys(order: dict) -> List[str]:
    """Kunci pencocokan: No. Resi (paling kuat) -> Order SN -> Order ID."""
    keys: List[str] = []
    for candidate in (order.get("trackingNumber"), order.get("orderSn"), order.get("orderId")):
        norm = _norm_text(candidate)
        if len(norm) >= 6 and norm not in keys:
            keys.append(norm)
    keys.sort(key=len, reverse=True)
    return keys


def _match_label_pages(
    chunk_orders: List[dict],
    pdf_bytes: bytes,
) -> Tuple[Dict[str, List[bytes]], int, List[str]]:
    """Cocokkan setiap halaman PDF dengan order memakai teks halaman.

    Return: (pages_by_order_id, jumlah_halaman_tak_cocok, catatan)
    """
    pages_by_order: Dict[str, List[bytes]] = {}
    notes: List[str] = []
    unmatched = 0

    key_map: List[Tuple[str, dict]] = []
    for order in chunk_orders:
        for key in _order_match_keys(order):
            key_map.append((key, order))
    key_map.sort(key=lambda item: len(item[0]), reverse=True)

    try:
        src = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception as exc:
        return pages_by_order, 0, [f"PDF label tidak bisa dibuka: {exc}"]

    try:
        page_count = src.page_count
        for page_index in range(page_count):
            page = src.load_page(page_index)
            try:
                text_norm = _norm_text(page.get_text())
            except Exception:
                text_norm = ""
            matched: Optional[dict] = None
            if text_norm:
                for key, order in key_map:
                    if key in text_norm:
                        matched = order
                        break
            # Fallback aman: PDF 1 halaman & hanya 1 order di chunk
            if matched is None and page_count == 1 and len(chunk_orders) == 1:
                matched = chunk_orders[0]
            if matched is None:
                unmatched += 1
                continue
            single = fitz.open()
            try:
                single.insert_pdf(src, from_page=page_index, to_page=page_index)
                pages_by_order.setdefault(matched["orderId"], []).append(single.tobytes())
            finally:
                single.close()
    finally:
        src.close()

    if unmatched:
        notes.append(f"{unmatched} halaman label tidak bisa dicocokkan dengan order (dilewati).")
    return pages_by_order, unmatched, notes


# ---------------------------------------------------------------------------
# Pengurutan + pemotongan batch + ZIP
# ---------------------------------------------------------------------------
def _write_batches(
    sorted_orders: List[dict],
    pages_by_order: Dict[str, List[bytes]],
    batch_size: int,
    out_dir: str,
    job: Optional[dict] = None,
) -> dict:
    """Tulis file PDF per batch (N resi per file) ke `out_dir` (blocking)."""
    os.makedirs(out_dir, exist_ok=True)
    ready = [o for o in sorted_orders if pages_by_order.get(o["orderId"])]
    missing = [o for o in sorted_orders if not pages_by_order.get(o["orderId"])]

    batches: List[dict] = []
    files: List[str] = []
    batch_no = 0
    total_batches = max(1, math.ceil(len(ready) / max(1, batch_size)))

    for start in range(0, len(ready), batch_size):
        chunk = ready[start:start + batch_size]
        batch_no += 1
        out_doc = fitz.open()
        try:
            for order in chunk:
                for page_bytes in pages_by_order.get(order["orderId"], []):
                    src = fitz.open(stream=page_bytes, filetype="pdf")
                    try:
                        out_doc.insert_pdf(src)
                    finally:
                        src.close()
            page_total = out_doc.page_count
            filename = f"Batch_{batch_no:02d}_{len(chunk)}_Resi.pdf"
            path = os.path.join(out_dir, filename)
            out_doc.save(path)
        finally:
            out_doc.close()

        raks = [str(o.get("rak")) for o in chunk if o.get("rak")]
        batches.append({
            "index": batch_no,
            "filename": filename,
            "count": len(chunk),
            "pages": page_total,
            "start_no": start + 1,
            "end_no": start + len(chunk),
            "rak_from": raks[0] if raks else "",
            "rak_to": raks[-1] if raks else "",
            "order_sns": [str(o.get("orderSn") or "") for o in chunk],
            "trackings": [str(o.get("trackingNumber") or "") for o in chunk],
            "order_ids": [str(o.get("orderId") or "") for o in chunk],
        })
        files.append(path)
        if job is not None:
            _job_progress(job, 80 + (batch_no / total_batches) * 15, f"Menulis batch {batch_no}/{total_batches}")
            _job_log(job, f"Batch {batch_no:02d} -> {filename} ({len(chunk)} resi, {page_total} halaman)")

    return {"batches": batches, "files": files, "missing": missing}


def _build_zip(files: List[str], zip_path: str) -> str:
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in files:
            zf.write(path, arcname=os.path.basename(path))
    return zip_path


async def _download_bytes(url: str, timeout: float = 180.0) -> bytes:
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            resp = await client.get(url)
            if resp.status_code >= 400:
                raise HTTPException(502, f"Unduh PDF gagal (HTTP {resp.status_code}) dari {url[:80]}")
            if not resp.content:
                raise HTTPException(502, f"PDF kosong dari {url[:80]}")
            return resp.content
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, f"Gagal unduh PDF label: {exc}")


# ---------------------------------------------------------------------------
# Job 1: Sinkronisasi pesanan
# ---------------------------------------------------------------------------
def _parse_date_ms(value: Optional[str], end_of_day: bool = False) -> Optional[int]:
    """Ubah 'YYYY-MM-DD' / 'YYYY-MM-DDTHH:MM' / epoch -> epoch milidetik (waktu lokal)."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        num = int(text)
        return num * 1000 if num < 10 ** 11 else num
    candidate = text[:19] if len(text) > 19 else text
    has_time = ("T" in candidate) or (":" in candidate)
    parsed_dt: Optional[datetime] = None
    for fmt in (
        "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d",
    ):
        try:
            parsed_dt = datetime.strptime(candidate, fmt)
            break
        except ValueError:
            continue
    if parsed_dt is None:
        return None
    if end_of_day and not has_time:
        parsed_dt = parsed_dt.replace(hour=23, minute=59, second=59)
    return int(parsed_dt.timestamp() * 1000)


# ListOrder (doc.ginee.com) membatasi rentang waktu maksimal 15 hari dan wajib
# menyertakan createSince ATAU lastUpdateSince. Bila operator tidak mengisi
# tanggal, dipakai jendela lastUpdate default di bawah ini.
LIST_ORDER_DEFAULT_LOOKBACK_DAYS = 14
LIST_ORDER_MAX_RANGE_DAYS = 15
LIST_ORDER_MAX_PAGES = 300

# Job lookup: batas pesanan yang disisir. GetOrders V3 hanya bisa disisir urut
# waktu (terlama dulu) dan satu hari sibuk bisa >6.000 pesanan untuk semua
# status (27-12-2026: ALL 6.367 vs READY_TO_SHIP 115-344), jadi default 7.000
# dipilih supaya satu hari penuh tetap tercakup. Bila saat menyisir dengan
# status tertentu masih ada nomor yang belum ketemu, job otomatis menyisir
# ulang dengan status ALL memakai batas LOOKUP_FALLBACK_MAX_ORDERS.
LOOKUP_MAX_ORDERS_DEFAULT = 7000
LOOKUP_FALLBACK_MAX_ORDERS = 10000
# Status yang belum diproses di Ginee sehingga belum punya No. Resi/AWB —
# label tidak bisa dicetak sebelum pesanan diproses.
LOOKUP_UNPRINTABLE_STATUSES = ("PENDING_PAYMENT", "PAID")


class _StatusOverride:
    """Bungkus request dengan `status` lain tanpa mengubah objek aslinya."""

    def __init__(self, base: Any, status: str):
        self._base = base
        self.status = status

    def __getattr__(self, name: str) -> Any:
        return getattr(self._base, name)


def _list_order_time_window(
    job: Optional[dict],
    date_from_ms: Optional[int],
    date_to_ms: Optional[int],
    style: str = "doc_v2",
) -> Dict[str, Optional[str]]:
    """Susun parameter waktu GetOrders (createSince/createTo atau lastUpdateSince/To).

    `style="oms_v3"` selalu memakai jendela createSince/createTo karena
    GetOrders V3 menolak request tanpa rentang waktu
    ("Invalid_time.Please add the time range condition").
    """
    now_ms = int(time.time() * 1000)
    if date_from_ms or date_to_ms:
        end_ms = date_to_ms or now_ms
        start_ms = date_from_ms or (end_ms - LIST_ORDER_DEFAULT_LOOKBACK_DAYS * 86400 * 1000)
        max_span = LIST_ORDER_MAX_RANGE_DAYS * 86400 * 1000
        if end_ms - start_ms > max_span:
            start_ms = end_ms - max_span
            if job is not None:
                _job_log(
                    job,
                    f"Rentang tanggal dipotong ke {LIST_ORDER_MAX_RANGE_DAYS} hari "
                    f"(batas ListOrder Ginee).",
                    "warn",
                )
        window = {
            "create_since": ms_to_iso_utc(start_ms),
            "create_to": ms_to_iso_utc(end_ms),
            "last_update_since": None,
            "last_update_to": None,
        }
        if job is not None:
            _job_log(
                job,
                f"Filter createSince={window['create_since']} s/d createTo={window['create_to']}.",
                "info",
            )
        return window

    start_ms = now_ms - LIST_ORDER_DEFAULT_LOOKBACK_DAYS * 86400 * 1000
    if str(style or "").lower() == "oms_v3":
        window = {
            "create_since": ms_to_iso_utc(start_ms),
            "create_to": ms_to_iso_utc(now_ms),
            "last_update_since": None,
            "last_update_to": None,
        }
        if job is not None:
            _job_log(
                job,
                f"Tanpa filter tanggal — memakai jendela {LIST_ORDER_DEFAULT_LOOKBACK_DAYS} hari: "
                f"createSince={window['create_since']} s/d createTo={window['create_to']}.",
                "info",
            )
        return window

    window = {
        "create_since": None,
        "create_to": None,
        "last_update_since": ms_to_iso_utc(start_ms),
        "last_update_to": ms_to_iso_utc(now_ms),
    }
    if job is not None:
        _job_log(
            job,
            f"Tanpa filter tanggal — memakai lastUpdateSince={window['last_update_since']} "
            f"s/d lastUpdateTo={window['last_update_to']}.",
            "info",
        )
    return window


async def _enrich_orders_oms(
    cfg: Dict[str, Any],
    job: dict,
    raw_orders: List[dict],
) -> List[dict]:
    """Lengkapi order hasil GetOrders V3 dengan detail GetOrder V3 (batch-get).

    Response `POST /openapi/v3/oms/order/list` hanya memuat ringkasan (tanpa
    SKU & tanpa nomor resi). Detail diambil per 100 orderId lewat
    `POST /openapi/v3/oms/order/item/batch-get` lalu digabung ke order
    ringkasannya. QPS batch-get = 5, jadi tiap panggilan diberi jeda.
    """
    order_ids = [str(o.get("orderId")) for o in raw_orders if o.get("orderId")]
    if not order_ids:
        return raw_orders
    chunk_size = max(1, min(int(cfg.get("batch_get_chunk") or 100), 100))
    chunks = [order_ids[i:i + chunk_size] for i in range(0, len(order_ids), chunk_size)]
    _job_log(
        job,
        f"Mengambil detail {len(order_ids):,} pesanan (SKU + no. resi) dalam "
        f"{len(chunks)} panggilan batch-get ...",
        "info",
    )

    details: Dict[str, dict] = {}
    for idx, ids in enumerate(chunks):
        payload = build_oms_batch_get_payload(cfg, ids)
        try:
            status_code, parsed, raw_text = await ginee_request(
                cfg, cfg["batch_get_path"], payload
            )
        except Exception as exc:
            _job_log(job, f"  batch-get {idx + 1}/{len(chunks)} gagal: {exc}", "warn")
            continue
        if not looks_like_success(status_code, parsed):
            _job_log(
                job,
                f"  batch-get {idx + 1}/{len(chunks)} gagal: "
                f"{describe_error(status_code, parsed, raw_text)}",
                "warn",
            )
            continue
        data = parsed.get("data") if isinstance(parsed, dict) else None
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and item.get("orderId"):
                    details[str(item["orderId"])] = item
        _job_progress(
            job,
            60 + ((idx + 1) / len(chunks)) * 20,
            f"Detail pesanan {idx + 1}/{len(chunks)}",
        )
        await asyncio.sleep(0.25)   # QPS batch-get = 5

    merged: List[dict] = []
    for order in raw_orders:
        detail = details.get(str(order.get("orderId") or ""))
        merged.append({**order, **detail} if detail else order)
    if details:
        _job_log(job, f"Detail diterima untuk {len(details):,} pesanan.", "ok")
    return merged


async def _fetch_orders_oms(
    cfg: Dict[str, Any],
    job: dict,
    req: Any,
    page_size: int,
    max_orders: int,
    date_from_ms: Optional[int],
    date_to_ms: Optional[int],
    enrich: bool = True,
) -> Tuple[List[dict], Optional[int], int]:
    """Tarik pesanan lewat GetOrders V3 (POST /openapi/v3/oms/order/list).

    Parameter yang teruji langsung ke Ginee:
      createSince + createTo (wajib), size (maks 100), orderStatus,
      nextCursor string ("epochMs#orderId").

    `enrich=False` mengembalikan baris ringkas saja (tanpa batch-get) — dipakai
    job lookup yang memilih sendiri pesanan mana yang perlu diambil detailnya.
    """
    window = _list_order_time_window(job, date_from_ms, date_to_ms, style="oms_v3")
    raw_orders: List[dict] = []
    cursor: Optional[Any] = None
    pages = 0

    while True:
        payload = build_oms_list_order_payload(
            cfg,
            create_since=window["create_since"] or "",
            create_to=window["create_to"] or "",
            size=page_size,
            status=req.status,
            next_cursor=cursor,
        )
        try:
            status_code, parsed, raw_text = await ginee_request(
                cfg, cfg["get_orders_path"], payload
            )
        except Exception as exc:
            raise HTTPException(502, f"Gagal menghubungi Ginee: {exc}")
        if not looks_like_success(status_code, parsed):
            raise HTTPException(
                502, f"GetOrders gagal. {describe_error(status_code, parsed, raw_text)}"
            )

        page_orders, _page_total = extract_orders_page(parsed)
        cursor = extract_next_cursor(parsed)
        if not page_orders:
            _job_log(job, f"Halaman {pages + 1} kosong — selesai.", "info")
            break

        raw_orders.extend(page_orders)
        pages += 1
        _job_progress(job, min(5 + pages * 4, 60), f"Menarik pesanan... {len(raw_orders):,}")
        _job_log(
            job,
            f"Halaman {pages}: {len(page_orders):,} pesanan (terkumpul {len(raw_orders):,}; "
            f"nextCursor={'ada' if cursor else 'tidak ada'})",
        )

        if len(raw_orders) >= max_orders:
            _job_log(job, f"Batas maksimum {max_orders:,} pesanan tercapai.", "warn")
            break
        if not cursor:
            break
        if pages >= LIST_ORDER_MAX_PAGES:
            _job_log(job, f"Batas {LIST_ORDER_MAX_PAGES} halaman tercapai — dihentikan.", "warn")
            break
        await asyncio.sleep(0.25)   # QPS GetOrders V3 = 5

    raw_orders = raw_orders[:max_orders]
    if enrich:
        raw_orders = await _enrich_orders_oms(cfg, job, raw_orders)
    return raw_orders, None, pages


async def _fetch_orders_doc(
    cfg: Dict[str, Any],
    job: dict,
    req: "SyncOrdersRequest",
    page_size: int,
    max_orders: int,
    date_from_ms: Optional[int],
    date_to_ms: Optional[int],
) -> Tuple[List[dict], Optional[int], int]:
    """Tarik pesanan lewat endpoint RESMI ListOrder (POST /openapi/order/v2/list-order).

    Paging memakai `data.nextCursor` (bukan nomor halaman) dan response tidak
    memuat total, jadi `total` selalu None. Return (orders_mentah, total, halaman).
    """
    window = _list_order_time_window(job, date_from_ms, date_to_ms)
    raw_orders: List[dict] = []
    cursor: Optional[Any] = None
    pages = 0

    while True:
        payload = build_list_order_payload(
            cfg,
            size=page_size,
            status=req.status,
            create_since=window["create_since"],
            create_to=window["create_to"],
            last_update_since=window["last_update_since"],
            last_update_to=window["last_update_to"],
            shop_ids=req.shops or None,
            next_cursor=cursor,
        )
        try:
            status_code, parsed, raw_text = await ginee_request(
                cfg, cfg["get_orders_path"], payload
            )
        except Exception as exc:
            raise HTTPException(502, f"Gagal menghubungi Ginee: {exc}")
        if not looks_like_success(status_code, parsed):
            raise HTTPException(
                502, f"ListOrder gagal. {describe_error(status_code, parsed, raw_text)}"
            )

        page_orders, _page_total = extract_orders_page(parsed)
        cursor = extract_next_cursor(parsed)
        if not page_orders:
            _job_log(job, f"Halaman {pages + 1} kosong — selesai.", "info")
            break

        raw_orders.extend(page_orders)
        pages += 1
        _job_progress(job, min(5 + pages * 4, 80), f"Menarik pesanan... {len(raw_orders):,}")
        _job_log(
            job,
            f"Halaman {pages}: {len(page_orders):,} pesanan (terkumpul {len(raw_orders):,}; "
            f"nextCursor={'ada' if cursor else 'tidak ada'})",
        )

        if len(raw_orders) >= max_orders:
            _job_log(job, f"Batas maksimum {max_orders:,} pesanan tercapai.", "warn")
            break
        if not cursor:
            break
        if pages >= LIST_ORDER_MAX_PAGES:
            _job_log(job, f"Batas {LIST_ORDER_MAX_PAGES} halaman tercapai — dihentikan.", "warn")
            break
        await asyncio.sleep(0.05)

    return raw_orders, None, pages


async def _fetch_orders_legacy(
    cfg: Dict[str, Any],
    job: dict,
    req: "SyncOrdersRequest",
    page_size: int,
    max_orders: int,
    date_from_ms: Optional[int],
    date_to_ms: Optional[int],
) -> Tuple[List[dict], Optional[int], int]:
    """Tarik pesanan lewat endpoint lama (pageNo/pageSize, mis. GetOrders v3)."""
    raw_orders = []
    total: Optional[int] = None
    total_pages: Optional[int] = None
    pages_done = 0
    page_no = 1
    _job_log(
        job,
        f"Menarik pesanan Ginee (status={req.status or 'ALL'}, maks {max_orders:,}, "
        f"{page_size}/halaman) ...",
        "info",
    )
    while True:
        payload = build_orders_payload(
            cfg, page_no, page_size,
            status=req.status,
            date_from_ms=date_from_ms,
            date_to_ms=date_to_ms,
            shop_ids=req.shops or None,
            courier=req.courier or None,
        )
        try:
            status_code, parsed, raw_text = await ginee_request(cfg, cfg["get_orders_path"], payload)
        except Exception as exc:
            raise HTTPException(502, f"Gagal menghubungi Ginee: {exc}")
        if not looks_like_success(status_code, parsed):
            raise HTTPException(502, f"GetOrders gagal. {describe_error(status_code, parsed, raw_text)}")

        page_orders, page_total = extract_orders_page(parsed)
        if page_total and page_total > 0:
            total = page_total
            total_pages = max(1, math.ceil(total / page_size))
        if not page_orders:
            _job_log(job, f"Halaman {page_no} kosong — selesai.", "info")
            break

        raw_orders.extend(page_orders)
        pages_done += 1
        if total:
            _job_progress(job, min(5 + (len(raw_orders) / max(total, 1)) * 70, 80),
                          f"Menarik pesanan {len(raw_orders):,} / {total:,}")
        else:
            _job_progress(job, min(80, 5 + pages_done * 4), f"Menarik pesanan... {len(raw_orders):,}")
        _job_log(job, f"Halaman {page_no}: {len(page_orders):,} pesanan "
                      f"(terkumpul {len(raw_orders):,}/{total or '?'})")

        if total and len(raw_orders) >= total:
            break
        if total_pages and page_no >= total_pages:
            break
        if len(page_orders) < page_size:
            break
        if len(raw_orders) >= max_orders:
            _job_log(job, f"Batas maksimum {max_orders:,} pesanan tercapai.", "warn")
            break
        if page_no >= 300:
            _job_log(job, "Batas 300 halaman tercapai — dihentikan.", "warn")
            break
        page_no += 1
        await asyncio.sleep(0.05)

    return raw_orders, total, pages_done


async def _sync_orders_runner(job: dict, req: "SyncOrdersRequest") -> dict:
    mode = (req.mode or "live").strip().lower()
    _job_progress(job, 2, "Menyiapkan sinkronisasi...")

    sku_map, map_note = await _fetch_sku_map(req.gudang_id or "")
    _job_log(job, map_note, "info" if sku_map else "warn")

    total: Optional[int] = None
    pages_done = 0
    orders: List[dict] = []

    if mode == "mock":
        mock_total = int(req.mock_count or 0) or min(int(req.max_orders or 0) or 120, 2000)
        mock_total = max(1, min(mock_total, 5000))
        _job_log(job, f"Mode SIMULASI aktif: membuat {mock_total:,} pesanan dummy.", "info")
        _job_progress(job, 10, f"Membuat {mock_total:,} pesanan simulasi...")
        await asyncio.sleep(0.05)
        orders = _mock_orders(mock_total, sku_map, req.status)
        total = mock_total
        pages_done = max(1, math.ceil(mock_total / 100))
        await asyncio.sleep(0)
    else:
        cfg = get_config()
        if not is_configured(cfg):
            raise HTTPException(
                400,
                "Kredensial Ginee belum diset. Isi GINEE_ACCESS_KEY & GINEE_SECRET_KEY di .env, "
                "atau pakai mode Simulasi (Mock).",
            )
        api_style = (cfg.get("api_style") or "oms_v3").strip().lower()
        # GetOrders V3 & ListOrder v2 membatasi `size` maksimal 100.
        max_page_size = 200 if api_style == "legacy_v3" else 100
        page_size = max(
            1, min(int(req.page_size or cfg.get("page_size") or 100), max_page_size)
        )
        max_orders = max(1, int(req.max_orders or 2000))
        date_from_ms = _parse_date_ms(req.date_from, end_of_day=False)
        date_to_ms = _parse_date_ms(req.date_to, end_of_day=True)
        if api_style == "legacy_v3":
            raw_orders, total, pages_done = await _fetch_orders_legacy(
                cfg, job, req, page_size, max_orders, date_from_ms, date_to_ms
            )
        elif api_style == "oms_v3":
            _job_log(
                job,
                f"Menarik pesanan Ginee via GetOrders V3 {cfg['get_orders_path']} "
                f"(status={req.status or 'ALL'}, maks {max_orders:,}, {page_size}/halaman) ...",
                "info",
            )
            raw_orders, total, pages_done = await _fetch_orders_oms(
                cfg, job, req, page_size, max_orders, date_from_ms, date_to_ms
            )
        else:
            _job_log(
                job,
                f"Menarik pesanan Ginee via ListOrder resmi (status={req.status or 'ALL'}, "
                f"maks {max_orders:,}, {page_size}/halaman) ...",
                "info",
            )
            raw_orders, total, pages_done = await _fetch_orders_doc(
                cfg, job, req, page_size, max_orders, date_from_ms, date_to_ms
            )

        orders = [normalize_order(x) for x in raw_orders[:max_orders] if isinstance(x, dict)]

    _job_progress(job, 85, "Memetakan SKU -> ID Internal / Nomor Rak...")
    seen: set = set()
    unique_orders: List[dict] = []
    for order in orders:
        oid = str(order.get("orderId") or "")
        if not oid or oid in seen:
            continue
        seen.add(oid)
        order["orderId"] = oid
        unique_orders.append(order)
    _apply_mapping(unique_orders, sku_map)

    session_id = uuid.uuid4().hex[:12]
    _SESSIONS[session_id] = {
        "id": session_id,
        "created": _now(),
        "mode": mode,
        "orders": {o["orderId"]: o for o in unique_orders},
        "label_chunks": {},
        "output_dir": None,
        "batches": [],
        "sku_map_size": len(sku_map),
    }

    mapped = sum(1 for o in unique_orders if o.get("mapped"))
    with_rak = sum(1 for o in unique_orders if o.get("rak"))
    with_tracking = sum(1 for o in unique_orders if o.get("trackingNumber"))
    _job_log(
        job,
        f"{len(unique_orders):,} pesanan siap — {mapped:,} cocok mapping, "
        f"{with_rak:,} punya Nomor Rak, {with_tracking:,} punya No. Resi.",
        "ok",
    )
    _job_progress(job, 95, "Menyimpan sesi...")
    await _state_save_sync(
        job, session_id, req, unique_orders,
        total=len(unique_orders), reported_total=total, pages_fetched=pages_done,
        mapped=mapped, with_rak=with_rak, with_tracking=with_tracking,
        sku_map_size=len(sku_map),
    )
    return {
        "session_id": session_id,
        "mode": mode,
        "total": len(unique_orders),
        "reported_total": total,
        "pages_fetched": pages_done,
        "mapped": mapped,
        "with_rak": with_rak,
        "with_tracking": with_tracking,
        "sku_map_size": len(sku_map),
        "orders": unique_orders,
    }


# ---------------------------------------------------------------------------
# Job 4: Cari pesanan dari daftar No. Pesanan / No. Resi (lookup)
#
# Hasil uji live 27-12-2026: POST /openapi/v3/oms/order/list TIDAK punya filter
# No. Pesanan / No. Resi (orderSn, orderSnList, orderIds, searchText,
# trackingNumber, ... semua diabaikan). Jadi pencarian dilakukan dengan
# menyisir jendela createSince/createTo lalu mencocokkan lokal:
#   * ListOrder V3  -> orderId, externalOrderSn (No. Pesanan marketplace),
#                      externalOrderId, orderStatus
#   * batch-get     -> logisticsInfos[].logisticsTrackingNumber (No. Resi/AWB),
#                      packageId (No. paket), printInfo.labelPrintStatus
#                      (PRINTED / NOT_PRINTED) + labelPrintTime
# ---------------------------------------------------------------------------
_LOOKUP_KEYWORD_SPLIT_RE = re.compile(r"[\s,;|\t]+")
_LOOKUP_MAX_KEYWORDS = 2000

# Field order yang dipakai sebagai kunci pencocokan -> label jenis cocok.
_LOOKUP_KEY_FIELDS = (
    ("orderSn", "orderSn"),               # No. Pesanan marketplace (externalOrderSn)
    ("externalOrderSn", "orderSn"),
    ("orderId", "orderId"),               # Order ID Ginee (SO...)
    ("trackingNumber", "tracking"),       # No. Resi / AWB ekspedisi
    ("packageId", "package"),             # No. Paket Ginee (OFG...)
)


def _lookup_keywords(req: "LookupOrdersRequest") -> List[str]:
    """Gabungkan `keywords` + `raw_text` menjadi daftar unik (urutan dipertahankan)."""
    pieces: List[str] = [str(x) for x in (req.keywords or [])]
    if req.raw_text:
        pieces.extend(_LOOKUP_KEYWORD_SPLIT_RE.split(str(req.raw_text)))
    out: List[str] = []
    seen: set = set()
    for piece in pieces:
        text = str(piece or "").strip().strip("\"'")
        if not text:
            continue
        norm = _norm_text(text)
        if len(norm) < 4 or norm in seen:
            continue
        seen.add(norm)
        out.append(text)
        if len(out) >= _LOOKUP_MAX_KEYWORDS:
            break
    return out


def _lookup_order_keys(order: dict) -> List[Tuple[str, str]]:
    """Kunci (ternormalisasi) milik satu order -> [(kunci, jenis_cocok), ...]."""
    keys: List[Tuple[str, str]] = []
    seen: set = set()
    for field, kind in _LOOKUP_KEY_FIELDS:
        norm = _norm_text(order.get(field))
        if len(norm) < 6 or norm in seen:
            continue
        seen.add(norm)
        keys.append((norm, kind))
    return keys


def _lookup_build_index(orders: List[dict]) -> Dict[str, Tuple[str, str]]:
    """Peta kunci ternormalisasi -> (orderId, jenis_cocok)."""
    index: Dict[str, Tuple[str, str]] = {}
    for order in orders:
        oid = str(order.get("orderId") or "")
        if not oid:
            continue
        for norm, kind in _lookup_order_keys(order):
            index.setdefault(norm, (oid, kind))
    return index


def _lookup_resolve(
    keywords: List[str],
    index: Dict[str, Tuple[str, str]],
) -> Tuple[List[dict], List[str]]:
    """Cocokkan tiap kata kunci ke index. Return (baris_ketemu, kata_kunci_belum)."""
    rows: List[dict] = []
    unresolved: List[str] = []
    for keyword in keywords:
        hit = index.get(_norm_text(keyword))
        if hit:
            rows.append({"keyword": keyword, "orderId": hit[0], "matched_by": hit[1]})
        else:
            unresolved.append(keyword)
    return rows, unresolved


def _lookup_row(keyword: str, matched_by: str, order: Optional[dict]) -> dict:
    """Satu baris laporan hasil pencarian untuk satu kata kunci."""
    order = order or {}
    return {
        "keyword": keyword,
        "matched_by": matched_by,
        "orderId": str(order.get("orderId") or ""),
        "orderSn": str(order.get("orderSn") or ""),
        "trackingNumber": str(order.get("trackingNumber") or ""),
        "courier": str(order.get("courier") or ""),
        "shopName": str(order.get("shopName") or ""),
        "channel": str(order.get("channel") or ""),
        "status": str(order.get("status") or ""),
        "labelPrintStatus": str(order.get("labelPrintStatus") or ""),
        "labelPrintTime": str(order.get("labelPrintTime") or ""),
        "rak": str(order.get("rak") or ""),
        "internal_id": str(order.get("internal_id") or ""),
        "skus": str(order.get("skus") or ""),
        "qty_total": int(order.get("qty_total") or 0),
        "mapped": bool(order.get("mapped")),
    }


async def _lookup_orders_runner(job: dict, req: "LookupOrdersRequest") -> dict:
    """Cari pesanan dari daftar No. Pesanan / No. Resi lalu (opsional) cetak label.

    Alur live (oms_v3):
      1. Sisir GetOrders V3 pada rentang Tanggal Dari/Sampai (tanpa batch-get).
      2. Cocokkan kata kunci ke orderId / No. Pesanan marketplace / No. paket.
      3. Bila masih ada yang belum ketemu DAN filter status bukan ALL -> sisir
         ulang otomatis dengan Semua Status (batas LOOKUP_FALLBACK_MAX_ORDERS).
         Contoh nyata 27-12-2026: 10 nomor yang dicari semuanya berstatus PAID
         sehingga 0 ketemu saat menyisir READY_TO_SHIP.
      4. Bila masih ada yang belum ketemu -> batch-get semua pesanan tersisir
         lalu cocokkan ke No. Resi (logisticsInfos[].logisticsTrackingNumber).
      5. Bila sudah ketemu tanpa batch-get -> ambil detail order yang ketemu
         saja untuk SKU, No. Resi, dan status cetak label (printInfo).
      6. Buat sesi berisi order yang ketemu (bisa dipakai Ambil Label AWB /
         Proses Batch seperti biasa). Dengan `auto_labels` kedua job itu
         dijalankan langsung di sini — kecuali order yang belum diproses
         (PAID / PENDING_PAYMENT) atau belum punya No. Resi.
    """
    mode = (req.mode or "live").strip().lower()
    keywords = _lookup_keywords(req)
    if not keywords:
        raise HTTPException(
            400,
            "Daftar No. Pesanan / No. Resi kosong. Tempel minimal satu nomor "
            "(satu per baris, boleh dipisah koma atau spasi).",
        )

    _job_progress(job, 2, "Menyiapkan pencarian...")
    _job_log(
        job,
        f"{len(keywords):,} kata kunci akan dicari sebagai No. Pesanan marketplace, "
        f"Order ID Ginee, atau No. Resi (AWB).",
        "info",
    )

    sku_map, map_note = await _fetch_sku_map(req.gudang_id or "")
    _job_log(job, map_note, "info" if sku_map else "warn")

    api_style = "oms_v3"
    scanned: List[dict] = []           # order ternormalisasi hasil sisir
    raw_by_id: Dict[str, dict] = {}    # orderId -> order mentah (sebelum detail)
    scanned_pages = 0
    enriched = False
    rows: List[dict] = []
    unresolved: List[str] = []
    by_id: Dict[str, dict] = {}
    status_used = (req.status or "ALL").strip() or "ALL"
    status_fallback = False            # True bila otomatis disisir ulang dengan ALL

    if mode == "mock":
        _job_log(
            job,
            f"Mode SIMULASI: membuat {len(keywords):,} pesanan dummy untuk kata kunci ini.",
            "info",
        )
        scanned = _mock_lookup_orders(keywords, sku_map)
        _apply_mapping(scanned, sku_map)
        rows = [
            {"keyword": kw, "orderId": o["orderId"], "matched_by": "mock"}
            for kw, o in zip(keywords, scanned)
        ]
        by_id = {str(o.get("orderId") or ""): o for o in scanned}
        _job_progress(job, 70, "Menyusun hasil pencarian...")
    else:
        cfg = get_config()
        if not is_configured(cfg):
            raise HTTPException(
                400,
                "Kredensial Ginee belum diset. Isi GINEE_ACCESS_KEY & GINEE_SECRET_KEY di .env, "
                "atau pakai mode Simulasi (Mock).",
            )
        api_style = (cfg.get("api_style") or "oms_v3").strip().lower()
        max_page_size = 200 if api_style == "legacy_v3" else 100
        page_size = max(
            1, min(int(req.page_size or cfg.get("page_size") or 100), max_page_size)
        )
        max_orders = max(1, int(req.max_orders or LOOKUP_MAX_ORDERS_DEFAULT))
        date_from_ms = _parse_date_ms(req.date_from, end_of_day=False)
        date_to_ms = _parse_date_ms(req.date_to, end_of_day=True)

        async def _scan(status_value: str, cap: int) -> Tuple[List[dict], int]:
            """Sisir satu jendela tanggal dengan filter status tertentu."""
            scan_req = _StatusOverride(req, status_value)
            if api_style == "legacy_v3":
                r_orders, _t, r_pages = await _fetch_orders_legacy(
                    cfg, job, scan_req, page_size, cap, date_from_ms, date_to_ms
                )
            elif api_style == "oms_v3":
                r_orders, _t, r_pages = await _fetch_orders_oms(
                    cfg, job, scan_req, page_size, cap, date_from_ms, date_to_ms,
                    enrich=False,
                )
            else:
                r_orders, _t, r_pages = await _fetch_orders_doc(
                    cfg, job, scan_req, page_size, cap, date_from_ms, date_to_ms
                )
            return [x for x in r_orders if isinstance(x, dict)], r_pages

        _job_log(
            job,
            f"Menyisir pesanan Ginee (status={status_used}, maks {max_orders:,}, "
            f"{page_size}/halaman) untuk dicocokkan dengan daftar nomor ...",
            "info",
        )
        raw_orders, scanned_pages = await _scan(status_used, max_orders)

        scanned = [normalize_order(x) for x in raw_orders]
        raw_by_id = {
            str(x.get("orderId") or ""): x for x in raw_orders if x.get("orderId")
        }
        _job_log(job, f"{len(scanned):,} pesanan disisir dari {scanned_pages} halaman.", "info")
        if len(raw_orders) >= max_orders:
            _job_log(
                job,
                f"Penyisiran berhenti di batas {max_orders:,} pesanan — bila ada nomor yang "
                f"belum ketemu, persempit Tanggal Dari/Sampai, naikkan Maks. pesanan, atau "
                f"pakai Status disisir yang lebih sempit.",
                "warn",
            )

        index = _lookup_build_index(scanned)
        rows, unresolved = _lookup_resolve(keywords, index)
        _job_log(
            job,
            f"Cocok dari daftar pesanan: {len(rows):,} kata kunci ketemu, "
            f"{len(unresolved):,} belum.",
            "info",
        )

        # Status selain ALL bisa menyembunyikan pesanan yang dicari: 27-12-2026
        # 10 nomor berstatus PAID (sudah dibayar, belum diproses) tidak masuk
        # filter READY_TO_SHIP sehingga hasilnya 0. Bila masih ada yang belum
        # ketemu, sisir ulang otomatis dengan Semua Status (batas lebih besar).
        if unresolved and status_used.upper() != "ALL":
            fb_cap = max(max_orders, LOOKUP_FALLBACK_MAX_ORDERS)
            _job_log(
                job,
                f"Status {status_used}: {len(rows):,} dari {len(keywords):,} nomor ketemu — "
                f"menyisir ulang dengan Semua Status (ALL, maks {fb_cap:,} pesanan) ...",
                "warn",
            )
            fb_orders, fb_pages = await _scan("ALL", fb_cap)
            status_fallback = True
            scanned_pages += fb_pages
            _job_log(
                job,
                f"Semua Status: {len(fb_orders):,} pesanan disisir dari {fb_pages} halaman.",
                "info",
            )
            if fb_orders and len(fb_orders) >= fb_cap:
                _job_log(
                    job,
                    f"Penyisiran Semua Status berhenti di batas {fb_cap:,} pesanan — bila ada "
                    f"nomor yang belum ketemu, persempit Tanggal Dari/Sampai.",
                    "warn",
                )
            merged_scan: Dict[str, dict] = {}
            for x in list(raw_orders) + list(fb_orders):
                if x.get("orderId"):
                    merged_scan.setdefault(str(x["orderId"]), x)
            raw_orders = list(merged_scan.values())
            raw_by_id = dict(merged_scan)
            scanned = [normalize_order(x) for x in raw_orders]
            status_used = "ALL"
            index = _lookup_build_index(scanned)
            rows, unresolved = _lookup_resolve(keywords, index)
            _job_log(
                job,
                f"Setelah menyisir Semua Status: {len(rows):,} kata kunci ketemu, "
                f"{len(unresolved):,} belum.",
                "info",
            )

        # No. Resi & No. paket tidak ada di response ListOrder V3 -> ambil detail
        # semua pesanan tersisir (batch-get per 100) lalu cocokkan ulang.
        if unresolved and api_style == "oms_v3" and raw_orders:
            _job_log(
                job,
                f"{len(unresolved):,} kata kunci belum ketemu — mencocokkan No. Resi "
                f"lewat batch-get ...",
                "info",
            )
            merged = await _enrich_orders_oms(cfg, job, raw_orders)
            enriched = True
            scanned = [normalize_order(x) for x in merged if isinstance(x, dict)]
            raw_by_id = {
                str(x.get("orderId") or ""): x
                for x in merged
                if isinstance(x, dict) and x.get("orderId")
            }
            index = _lookup_build_index(scanned)
            rows, unresolved = _lookup_resolve(keywords, index)
            _job_log(
                job,
                f"Setelah cocok No. Resi: {len(rows):,} kata kunci ketemu, "
                f"{len(unresolved):,} belum.",
                "info",
            )

        # Semua sudah ketemu dari daftar -> ambil detail hanya untuk order tersebut
        # supaya kolom No. Resi & status cetak label ikut terisi.
        if rows and api_style == "oms_v3" and not enriched:
            wanted: List[str] = []
            for row in rows:
                if row["orderId"] not in wanted:
                    wanted.append(row["orderId"])
            need = [raw_by_id[oid] for oid in wanted if oid in raw_by_id]
            if need:
                _job_log(
                    job,
                    f"Mengambil detail {len(need):,} pesanan (SKU, No. Resi, status cetak label) ...",
                    "info",
                )
                merged = await _enrich_orders_oms(cfg, job, need)
                detail_by_id = {
                    str(x.get("orderId") or ""): normalize_order(x)
                    for x in merged
                    if isinstance(x, dict) and x.get("orderId")
                }
                scanned = [
                    detail_by_id.get(str(o.get("orderId") or ""), o) for o in scanned
                ]
                index = _lookup_build_index(scanned)
                rows, unresolved = _lookup_resolve(keywords, index)

        by_id = {str(o.get("orderId") or ""): o for o in scanned}
        _job_progress(job, 75, "Menyusun hasil pencarian...")

    matched_orders: List[dict] = []
    seen_ids: set = set()
    for row in rows:
        oid = str(row["orderId"])
        order = by_id.get(oid)
        if not order or oid in seen_ids:
            continue
        seen_ids.add(oid)
        matched_orders.append(dict(order))
    _apply_mapping(matched_orders, sku_map)
    final_by_id = {str(o.get("orderId") or ""): o for o in matched_orders}
    results = [
        _lookup_row(
            row["keyword"],
            row["matched_by"],
            final_by_id.get(str(row["orderId"])) or by_id.get(str(row["orderId"])),
        )
        for row in rows
    ]

    session_id = uuid.uuid4().hex[:12]
    _SESSIONS[session_id] = {
        "id": session_id,
        "created": _now(),
        "mode": mode,
        "orders": {o["orderId"]: o for o in matched_orders},
        "label_chunks": {},
        "output_dir": None,
        "batches": [],
        "sku_map_size": len(sku_map),
    }

    mapped = sum(1 for o in matched_orders if o.get("mapped"))
    with_rak = sum(1 for o in matched_orders if o.get("rak"))
    with_tracking = sum(1 for o in matched_orders if o.get("trackingNumber"))
    printed = sum(
        1 for o in matched_orders
        if str(o.get("labelPrintStatus") or "").upper() == "PRINTED"
    )
    _job_log(
        job,
        f"{len(matched_orders):,} pesanan cocok dari {len(keywords):,} kata kunci — "
        f"{printed:,} label sudah dicetak, {len(matched_orders) - printed:,} belum; "
        f"{len(unresolved):,} kata kunci tidak ditemukan.",
        "ok" if matched_orders else "warn",
    )
    if unresolved:
        preview = ", ".join(unresolved[:20])
        _job_log(
            job,
            f"Tidak ditemukan: {preview}{' ...' if len(unresolved) > 20 else ''}",
            "warn",
        )

    _job_progress(job, 80, "Menyimpan sesi...")
    await _state_save_sync(
        job, session_id, req, matched_orders,
        total=len(matched_orders), reported_total=None, pages_fetched=scanned_pages,
        mapped=mapped, with_rak=with_rak, with_tracking=with_tracking,
        sku_map_size=len(sku_map),
    )

    label_result: Optional[dict] = None
    batch_result: Optional[dict] = None
    label_error = ""
    matched_ids = [o["orderId"] for o in matched_orders]

    # Pesanan yang belum diproses di Ginee (PAID / PENDING_PAYMENT) atau belum
    # punya No. Resi tidak bisa dicetak labelnya — lewati dan beri penjelasan
    # supaya tidak muncul error cetak yang membingungkan.
    unprintable = [
        o for o in matched_orders
        if str(o.get("status") or "").upper() in LOOKUP_UNPRINTABLE_STATUSES
        or not str(o.get("trackingNumber") or "").strip()
    ]
    unprintable_ids = {o["orderId"] for o in unprintable}
    labelable_ids = [oid for oid in matched_ids if oid not in unprintable_ids]
    if unprintable and req.auto_labels:
        unprintable_statuses = sorted({
            str(o.get("status") or "-").upper() for o in unprintable
        })
        note = (
            f"{len(unprintable):,} pesanan belum diproses di Ginee "
            f"(status {', '.join(unprintable_statuses)}) sehingga belum punya No. Resi — "
            f"label tidak bisa dicetak sebelum pesanannya diproses. Pesanan lain tetap dicetak."
        )
        label_error = note
        _job_log(job, note, "warn")

    if req.auto_labels and labelable_ids:
        _job_log(job, f"Langsung ambil label AWB untuk {len(labelable_ids):,} pesanan ...", "info")
        try:
            label_result = await _fetch_labels_runner(
                job,
                FetchLabelsRequest(
                    session_id=session_id, order_ids=labelable_ids,
                    mode=mode, chunk_size=req.chunk_size,
                ),
            )
            batch_result = await _process_batches_runner(
                job,
                ProcessBatchesRequest(
                    session_id=session_id, order_ids=labelable_ids,
                    batch_size=req.batch_size, mode=mode,
                ),
            )
        except HTTPException as exc:
            label_error = (label_error + " " + str(exc.detail)).strip()
            _job_log(job, f"Ambil label otomatis gagal: {exc.detail}", "warn")

    return {
        "session_id": session_id,
        "mode": mode,
        "total": len(matched_orders),
        "reported_total": None,
        "pages_fetched": scanned_pages,
        "scanned_orders": len(scanned),
        "mapped": mapped,
        "with_rak": with_rak,
        "with_tracking": with_tracking,
        "sku_map_size": len(sku_map),
        "keywords_total": len(keywords),
        "matched_count": len(matched_orders),
        "status_used": status_used,
        "status_fallback": status_fallback,
        "results": results,
        "not_found": unresolved,
        "orders": matched_orders,
        "auto_labels": bool(req.auto_labels),
        "label_error": label_error,
        "label_result": label_result,
        "batch_result": batch_result,
    }


# ---------------------------------------------------------------------------
# Job 2: Ambil / cetak label AWB
#   doc_v2    -> PrintOrder resmi (POST /openapi/order/v1/print), 1 orderId/request
#   legacy_v3 -> printFastAWB lalu fallback printAWB (batch orderIds)
# ---------------------------------------------------------------------------
def _session_chunks(session: dict) -> List[dict]:
    chunks = session.get("label_chunks") or {}
    return list(chunks.values()) if isinstance(chunks, dict) else list(chunks)


async def _request_labels_doc(
    cfg: dict,
    order_ids: List[str],
    job: Optional[dict] = None,
) -> Tuple[List[str], str]:
    """PrintOrder resmi (POST /openapi/order/v1/print) — satu orderId per request.

    Response sukses memuat `data.pdfUrl` (presigned URL OSS Ginee). Order yang
    gagal dilewati supaya order lain tetap dapat label; error pertama dipakai
    sebagai pesan bila tidak ada satu pun URL yang didapat.
    """
    path = cfg["print_awb_path"]
    urls: List[str] = []
    first_error = ""
    for order_id in order_ids:
        payload = build_print_order_payload(cfg, order_id)
        try:
            status_code, parsed, raw_text = await ginee_request(cfg, path, payload)
        except Exception as exc:
            message = f"printOrder {order_id}: {exc}"
            if job is not None:
                _job_log(job, f"  {message}", "warn")
            first_error = first_error or message
            continue
        if not looks_like_success(status_code, parsed):
            message = f"printOrder {order_id}: {describe_error(status_code, parsed, raw_text)}"
            if job is not None:
                _job_log(job, f"  {message}", "warn")
            first_error = first_error or message
            continue
        found = collect_pdf_urls(parsed)
        if not found:
            message = f"printOrder {order_id}: response sukses tapi tanpa pdfUrl"
            if job is not None:
                _job_log(job, f"  {message}", "warn")
            first_error = first_error or message
            continue
        urls.extend(u for u in found if u not in urls)
        await asyncio.sleep(0.02)

    if not urls:
        raise HTTPException(
            502,
            f"Gagal ambil label AWB. {first_error or 'tidak ada PDF yang dihasilkan Ginee'}",
        )
    return urls, "printOrder"


async def _request_labels_oms(
    cfg: dict,
    order_ids: List[str],
    job: Optional[dict] = None,
) -> Tuple[List[str], str]:
    """Cetak label gaya OMS V3: PrintFastAWB V3 dulu, fallback PrintAWB V3.

    Keduanya hanya menerima SATU `orderId` per request:
      * fast-print : documentType wajib SHIPPING_LABEL, QPS 20 → dicoba lebih dulu
      * print      : documentType LABEL / PACKAGE, QPS 5
    Urutan ini hasil uji live 27-12-2026: `print` membalas BUSINESS_ERROR dengan
    message null untuk order yang justru sukses di `fast-print`, jadi fast-print
    didahulukan supaya tidak ada panggilan sia-sia.
    QPS PrintAWB = 5, jadi tiap order diberi jeda ±0,25 detik. Order yang gagal
    dilewati supaya order lain tetap dapat label.
    """
    urls: List[str] = []
    first_error = ""
    source = "printAWB(oms_v3)"
    for order_id in order_ids:
        attempts = (
            (
                "printFastAWB",
                cfg["print_fast_awb_path"],
                build_oms_fast_print_payload(cfg, order_id),
            ),
            ("printAWB", cfg["print_awb_path"], build_oms_print_payload(cfg, order_id)),
        )
        errors: List[str] = []
        got: List[str] = []
        for label, path, payload in attempts:
            try:
                status_code, parsed, raw_text = await ginee_request(cfg, path, payload)
            except Exception as exc:
                errors.append(f"{label}: {exc}")
                continue
            if not looks_like_success(status_code, parsed):
                # PrintAWB V3 membalas BUSINESS_ERROR dengan message null; pesan
                # aslinya biasanya baru muncul di PrintFastAWB V3 di bawah.
                errors.append(f"{label}: {describe_error(status_code, parsed, raw_text)}")
                continue
            found = collect_pdf_urls(parsed)
            if found:
                got = found
                source = f"{label}(oms_v3)"
                break
            errors.append(f"{label}: response sukses tapi tanpa pdfUrl")
        if got:
            urls.extend(u for u in got if u not in urls)
        else:
            detail = f"{order_id} -> " + " | ".join(errors or ["tidak ada PDF"])
            first_error = first_error or detail
            if job is not None:
                _job_log(job, f"  {detail}", "warn")
        await asyncio.sleep(0.25)   # QPS PrintAWB = 5

    if not urls:
        hint = ""
        if "custom template" in (first_error or "").lower():
            hint = (
                " Template cetak di dashboard Ginee masih 'Custom Template'. Cetak lewat API "
                "hanya mendukung template channel: buka Ginee -> Pengaturan -> Template Cetak, "
                "pilih template channel (bukan custom) untuk shop terkait, lalu ulangi."
            )
        raise HTTPException(
            502,
            f"Gagal ambil label AWB. {first_error or 'tidak ada PDF yang dihasilkan Ginee'}{hint}",
        )
    return urls, source


async def _request_labels(
    cfg: dict,
    order_ids: List[str],
    job: Optional[dict] = None,
) -> Tuple[List[str], str]:
    """Minta Ginee mencetak label untuk `order_ids`. Return (pdf_urls, sumber)."""
    style = (cfg.get("api_style") or "oms_v3").strip().lower()
    if style == "oms_v3":
        return await _request_labels_oms(cfg, order_ids, job)
    if style != "legacy_v3":
        return await _request_labels_doc(cfg, order_ids, job)

    payload = build_print_awb_payload(cfg, order_ids)
    last_error = ""
    for label, path in (
        ("printFastAWB", cfg["print_fast_awb_path"]),
        ("printAWB", cfg["print_awb_path"]),
    ):
        try:
            status_code, parsed, raw_text = await ginee_request(cfg, path, payload)
        except Exception as exc:
            last_error = f"{label}: {exc}"
            continue
        if looks_like_success(status_code, parsed):
            urls = collect_pdf_urls(parsed)
            if urls:
                return urls, label
            last_error = f"{label}: response sukses tapi tidak berisi URL PDF"
            continue
        last_error = f"{label}: {describe_error(status_code, parsed, raw_text)}"
    raise HTTPException(502, f"Gagal ambil label AWB. {last_error}")


async def _fetch_labels_runner(job: dict, req: "FetchLabelsRequest") -> dict:
    session = _require_session(req.session_id)
    mode = (req.mode or session.get("mode") or "live").strip().lower()

    order_ids: List[str] = []
    for raw in req.order_ids or []:
        oid = str(raw)
        if oid in session["orders"] and oid not in order_ids:
            order_ids.append(oid)
    if not order_ids:
        raise HTTPException(400, "Tidak ada pesanan terpilih yang valid di sesi ini.")

    chunk_size = int(req.chunk_size or get_config().get("label_chunk_size") or 50)
    chunk_size = max(1, min(chunk_size, 100))
    chunks = [order_ids[i:i + chunk_size] for i in range(0, len(order_ids), chunk_size)]
    _job_log(job, f"Mencetak label {len(order_ids):,} pesanan dalam {len(chunks)} chunk "
                  f"(maks {chunk_size} order/chunk).", "info")

    chunk_store: Dict[str, dict] = dict(session.get("label_chunks") or {})
    details: List[dict] = []
    total_urls = 0

    if mode == "mock":
        for idx, ids in enumerate(chunks):
            key = f"{ids[0]}:{len(ids)}"
            chunk_store[key] = {
                "index": idx + 1, "order_ids": ids, "pdf_urls": [], "mock": True, "source": "mock",
            }
            details.append({"index": idx + 1, "count": len(ids), "pdf_urls": 0, "source": "mock"})
            _job_progress(job, 5 + ((idx + 1) / len(chunks)) * 90, f"Simulasi label {idx + 1}/{len(chunks)}")
            await asyncio.sleep(0)
        _job_log(job, f"Mode SIMULASI: {len(chunks)} chunk label siap diproses.", "ok")
    else:
        cfg = get_config()
        if not is_configured(cfg):
            raise HTTPException(400, "Kredensial Ginee belum diset — tidak bisa mencetak label.")
        for idx, ids in enumerate(chunks):
            _job_progress(job, 5 + (idx / len(chunks)) * 90, f"Mencetak label {idx + 1}/{len(chunks)}")
            _job_log(job, f"Chunk {idx + 1}/{len(chunks)}: minta label {len(ids)} order ...")
            urls, source = await _request_labels(cfg, ids, job)
            key = f"{ids[0]}:{len(ids)}"
            chunk_store[key] = {
                "index": idx + 1, "order_ids": ids, "pdf_urls": urls, "mock": False, "source": source,
            }
            total_urls += len(urls)
            details.append({"index": idx + 1, "count": len(ids), "pdf_urls": len(urls), "source": source})
            _job_log(job, f"  → {len(urls)} URL PDF diterima dari {source}.", "ok")
            await asyncio.sleep(0.05)

    session["label_chunks"] = chunk_store
    await _state_mark(job, req.session_id, "labeled")
    return {
        "session_id": req.session_id,
        "mode": mode,
        "chunks": len(chunks),
        "chunk_size": chunk_size,
        "orders_covered": len(order_ids),
        "total_pdf_urls": total_urls,
        "details": details,
    }


# ---------------------------------------------------------------------------
# Job 3: Unduh label -> cocokkan -> urutkan per Rak -> potong batch -> ZIP
# ---------------------------------------------------------------------------
async def _process_batches_runner(job: dict, req: "ProcessBatchesRequest") -> dict:
    session = _require_session(req.session_id)
    mode = (req.mode or session.get("mode") or "live").strip().lower()
    batch_size = max(1, min(int(req.batch_size or 50), 500))

    order_ids: List[str] = []
    for raw in req.order_ids or []:
        oid = str(raw)
        if oid in session["orders"] and oid not in order_ids:
            order_ids.append(oid)
    if not order_ids:
        raise HTTPException(400, "Tidak ada pesanan terpilih yang valid di sesi ini.")
    selected_ids = set(order_ids)
    selected = [session["orders"][oid] for oid in order_ids]

    chunks = [
        c for c in _session_chunks(session)
        if any(oid in selected_ids for oid in (c.get("order_ids") or []))
    ]
    if not chunks and mode == "mock":
        # Mode simulasi boleh langsung proses tanpa langkah "Ambil Label AWB"
        chunks = [
            {"index": i // 50 + 1, "order_ids": order_ids[i:i + 50], "pdf_urls": [], "mock": True, "source": "mock"}
            for i in range(0, len(order_ids), 50)
        ]
        _job_log(job, "Mode SIMULASI: chunk label dibuat otomatis.", "info")
    if not chunks:
        raise HTTPException(400, "Belum ada data label untuk pesanan ini. Jalankan 'Ambil Label AWB' dulu.")

    pages_by_order: Dict[str, List[bytes]] = {}
    unmatched_pages = 0
    warnings: List[str] = []

    for idx, chunk in enumerate(chunks):
        chunk_orders = [
            session["orders"][oid] for oid in (chunk.get("order_ids") or []) if oid in session["orders"]
        ]
        if not chunk_orders:
            continue
        _job_progress(job, 3 + (idx / len(chunks)) * 72, f"Memproses label chunk {idx + 1}/{len(chunks)}")
        _job_log(job, f"Chunk {idx + 1}/{len(chunks)}: {len(chunk_orders)} order ...")

        pdfs: List[bytes] = []
        if chunk.get("mock"):
            mock_orders = [o for o in chunk_orders if o["orderId"] in selected_ids]
            if mock_orders:
                pdfs.append(await asyncio.to_thread(_build_mock_label_pdf, mock_orders))
        else:
            for url in chunk.get("pdf_urls") or []:
                try:
                    pdfs.append(await _download_bytes(url))
                except HTTPException as exc:
                    warnings.append(str(exc.detail))
                    _job_log(job, f"  Gagal unduh PDF: {exc.detail}", "warn")

        for pdf_bytes in pdfs:
            pages, unmatched, notes = await asyncio.to_thread(_match_label_pages, chunk_orders, pdf_bytes)
            unmatched_pages += unmatched
            for note in notes:
                if note not in warnings:
                    warnings.append(note)
            for oid, page_list in pages.items():
                if oid in selected_ids:
                    pages_by_order.setdefault(oid, []).extend(page_list)
        await asyncio.sleep(0)

    if not pages_by_order:
        raise HTTPException(400, "Tidak ada halaman label yang berhasil dicocokkan dengan pesanan.")

    sorted_orders = sorted(selected, key=_rak_sort_key)
    _job_log(job, f"Mengurutkan {len(sorted_orders):,} resi berdasarkan Zona/Nomor Rak, "
                  f"lalu memotong {batch_size} resi per file ...", "info")

    out_dir = os.path.join(_output_root(), f"{req.session_id}_{uuid.uuid4().hex[:6]}")
    write_result = await asyncio.to_thread(
        _write_batches, sorted_orders, pages_by_order, batch_size, out_dir, job
    )
    batches: List[dict] = write_result["batches"]
    missing: List[dict] = write_result["missing"]

    _job_progress(job, 96, "Membuat file ZIP...")
    zip_path = os.path.join(out_dir, "Semua_Batch_Resi.zip")
    await asyncio.to_thread(_build_zip, write_result["files"], zip_path)

    session["output_dir"] = out_dir
    session["batches"] = batches

    zip_url = f"/api/ginee-v3/batches/{req.session_id}/zip"
    for batch in batches:
        batch["url"] = f"/api/ginee-v3/batches/{req.session_id}/{batch['index']}"

    if missing:
        _job_log(job, f"{len(missing):,} pesanan tanpa halaman label — dilewati.", "warn")
    total_pages = sum(int(b["pages"]) for b in batches)
    _job_log(job, f"{len(batches)} file batch dibuat ({total_pages:,} halaman).", "ok")

    await _state_save_batches(job, session)

    return {
        "session_id": req.session_id,
        "mode": mode,
        "batch_size": batch_size,
        "total_selected": len(selected),
        "total_orders_in_batches": sum(int(b["count"]) for b in batches),
        "total_batches": len(batches),
        "total_pages": total_pages,
        "missing_label_count": len(missing),
        "missing_label_orders": [
            {
                "orderSn": o.get("orderSn") or "",
                "trackingNumber": o.get("trackingNumber") or "",
                "skus": o.get("skus") or "",
            }
            for o in missing[:200]
        ],
        "unmatched_pages": unmatched_pages,
        "warnings": warnings[:50],
        "batches": batches,
        "zip_url": zip_url,
        "zip_name": f"Ginee_Resi_{len(batches)}_Batch.zip",
    }


# ---------------------------------------------------------------------------
# Request models
# ---------------------------------------------------------------------------
class SyncOrdersRequest(BaseModel):
    mode: str = "live"
    status: Optional[str] = "READY_TO_SHIP"
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    shops: Optional[List[str]] = None
    courier: Optional[str] = None
    max_orders: int = 2000
    mock_count: Optional[int] = None
    gudang_id: Optional[str] = None
    page_size: Optional[int] = None


class FetchLabelsRequest(BaseModel):
    session_id: str
    order_ids: Optional[List[str]] = None
    mode: Optional[str] = None
    chunk_size: Optional[int] = None


class ProcessBatchesRequest(BaseModel):
    session_id: str
    order_ids: Optional[List[str]] = None
    batch_size: int = 50
    mode: Optional[str] = None


class DiagnoseRequest(BaseModel):
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    status: Optional[str] = "READY_TO_SHIP"
    probe: bool = True


class LookupOrdersRequest(BaseModel):
    """Daftar No. Pesanan marketplace / No. Resi (AWB) / Order ID Ginee."""
    keywords: Optional[List[str]] = None   # satu nomor per elemen
    raw_text: Optional[str] = None         # alternatif: tempelan bebas (baris/koma/spasi)
    mode: str = "live"
    # Filter status saat menyisir. Nilai asli Ginee: PENDING_PAYMENT, PAID,
    # READY_TO_SHIP, SHIPPING, CANCELLED (SHIPPED/DELIVERED -> 0 hasil).
    # ALL = semua status; bila status selain ALL masih menyisakan nomor yang
    # belum ketemu, job otomatis menyisir ulang dengan ALL.
    status: Optional[str] = "ALL"
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    shops: Optional[List[str]] = None
    courier: Optional[str] = None
    gudang_id: Optional[str] = None
    max_orders: int = LOOKUP_MAX_ORDERS_DEFAULT   # 1 hari ALL bisa >6.000 pesanan
    page_size: Optional[int] = None
    auto_labels: bool = False              # True = langsung cetak label + batch PDF
    batch_size: int = 50
    chunk_size: Optional[int] = None


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@router.get("/status")
async def ginee_beta_status() -> dict:
    cfg = get_config()
    state_url, state_key = _state_creds()
    return {
        "configured": is_configured(cfg),
        "access_key": mask_secret(cfg["access_key"]),
        "secret_key_set": bool(cfg["secret_key"]),
        "base_url": cfg["base_url"],
        "country": cfg["country"],
        "auth_mode": cfg["auth_mode"],
        "auth_modes_supported": list(AUTH_MODES),
        "api_style": cfg["api_style"],
        "api_version": cfg["api_version"],
        "paths": {
            "get_orders": cfg["get_orders_path"],
            "batch_get": cfg["batch_get_path"],
            "print_awb": cfg["print_awb_path"],
            "print_fast_awb": cfg["print_fast_awb_path"],
        },
        "print_document_type": cfg["print_document_type"],
        "print_fast_document_type": cfg["print_fast_document_type"],
        "page_size": cfg["page_size"],
        "batch_get_chunk": cfg["batch_get_chunk"],
        "label_chunk_size": cfg["label_chunk_size"],
        "state_store": {
            "configured": bool(state_url and state_key),
            "url": state_url,
            "key_set": bool(state_key),
            "tables": {"sessions": STATE_SESSIONS_TABLE, "orders": STATE_ORDERS_TABLE},
            "env": "GINEE_STATE_SUPABASE_URL / GINEE_STATE_SUPABASE_KEY (.env.ginee)",
            "schema_file": "setup_ginee_sync_tables.sql",
        },
        "notes": [
            "Kredensial hanya dibaca backend dari .env / .env.ginee (GINEE_ACCESS_KEY / GINEE_SECRET_KEY).",
            "Mode Simulasi (Mock) tetap bisa dipakai tanpa kredensial Ginee.",
            "Riwayat sinkronisasi ditulis ke Supabase VPS (tabel ginee_beta_sync_sessions / ginee_beta_sync_orders) bila state store diset.",
        ],
    }


@router.get("/history")
async def ginee_beta_history(limit: int = 20) -> dict:
    """Daftar sesi sinkronisasi terakhir (dibaca dari Supabase VPS)."""
    url, key = _state_creds()
    if not url or not key:
        return {
            "configured": False,
            "items": [],
            "message": (
                "State store belum diset. Isi GINEE_STATE_SUPABASE_URL & "
                "GINEE_STATE_SUPABASE_KEY di .env.ginee lalu jalankan setup_ginee_sync_tables.sql."
            ),
        }
    limit = max(1, min(int(limit or 20), 100))
    ok, data, err = await _state_request(
        "GET", STATE_SESSIONS_TABLE,
        params={"select": "*", "order": "created_at.desc", "limit": str(limit)},
    )
    if not ok:
        return {"configured": True, "items": [], "message": err}
    return {"configured": True, "items": data or [], "message": ""}


@router.get("/history/{session_id}")
async def ginee_beta_history_detail(session_id: str) -> dict:
    """Detail satu sesi sinkronisasi + daftar pesanannya (dari Supabase VPS)."""
    sid = str(session_id or "").strip()
    if not sid:
        raise HTTPException(400, "session_id wajib diisi.")
    ok, data, err = await _state_request(
        "GET", STATE_SESSIONS_TABLE,
        params={"select": "*", "session_id": f"eq.{sid}", "limit": "1"},
    )
    if not ok:
        raise HTTPException(502, err)
    session = (data or [None])[0] if isinstance(data, list) else None
    if not session:
        raise HTTPException(404, "Riwayat sesi tidak ditemukan di Supabase.")
    ok, orders, err = await _state_request(
        "GET", STATE_ORDERS_TABLE,
        params={"select": "*", "session_id": f"eq.{sid}", "order": "order_sn.asc", "limit": "5000"},
    )
    if not ok:
        raise HTTPException(502, err)
    return {"session": session, "orders": orders or []}


@router.post("/diagnose")
async def ginee_beta_diagnose(req: DiagnoseRequest) -> dict:
    """Uji koneksi + cari mode signature yang diterima Ginee."""
    cfg = get_config()
    if not is_configured(cfg):
        raise HTTPException(400, "Kredensial Ginee belum diset di .env.")
    if not req.probe:
        return {
            "probed": False,
            "current_auth_mode": cfg["auth_mode"],
            "message": "Probe dilewati.",
        }

    results: List[dict] = []
    suggested: Optional[str] = None
    date_from_ms = _parse_date_ms(req.date_from)
    date_to_ms = _parse_date_ms(req.date_to, end_of_day=True)

    api_style = (cfg.get("api_style") or "oms_v3").strip().lower()
    if api_style == "legacy_v3":
        payload = build_orders_payload(
            cfg, 1, 1,
            status=req.status,
            date_from_ms=date_from_ms,
            date_to_ms=date_to_ms,
        )
    elif api_style == "oms_v3":
        # GetOrders V3 wajib createSince + createTo; tanpa itu Ginee membalas
        # "Invalid_time.Please add the time range condition".
        window = _list_order_time_window(None, date_from_ms, date_to_ms, style="oms_v3")
        payload = build_oms_list_order_payload(
            cfg,
            create_since=window["create_since"] or "",
            create_to=window["create_to"] or "",
            size=1,
            status=req.status,
        )
    else:
        # ListOrder resmi menolak request tanpa createSince / lastUpdateSince,
        # jadi payload diagnose harus memakai bentuk yang sama dengan sync.
        window = _list_order_time_window(None, date_from_ms, date_to_ms)
        payload = build_list_order_payload(
            cfg,
            size=1,
            status=req.status,
            create_since=window["create_since"],
            create_to=window["create_to"],
            last_update_since=window["last_update_since"],
            last_update_to=window["last_update_to"],
        )

    for auth_mode in AUTH_MODES:
        try:
            status_code, parsed, raw_text = await ginee_request(
                cfg, cfg["get_orders_path"], payload, auth_mode=auth_mode
            )
            ok = looks_like_success(status_code, parsed)
            sample = "OK" if ok else describe_error(status_code, parsed, raw_text)
            results.append({
                "auth_mode": auth_mode,
                "http_status": status_code,
                "ok": ok,
                "sample": sample[:300],
            })
            if ok:
                suggested = auth_mode
                break
        except Exception as exc:
            results.append({
                "auth_mode": auth_mode,
                "http_status": None,
                "ok": False,
                "sample": str(exc)[:300],
            })

    hint = ""
    samples = " ".join((r.get("sample") or "") for r in results).lower()
    denied = "no access to this api" in samples or "access denied" in samples
    unknown_account = "akun tidak ditemukan" in samples or "account not found" in samples
    if suggested and suggested != cfg["auth_mode"]:
        hint = f"Set GINEE_AUTH_MODE={suggested} di .env lalu restart backend."
    elif not suggested and unknown_account:
        hint = ("Access key tidak dikenali Ginee ('Akun tidak ditemukan'). Cek "
                "GINEE_ACCESS_KEY / GINEE_SECRET_KEY: pastikan key dibuat di dashboard Ginee "
                "(Open Platform) untuk akun yang benar, bukan key sandbox / key yang sudah dihapus.")
    elif not suggested and denied:
        hint = ("Header & signature sudah diterima gateway (bukan 'Akun tidak ditemukan'), tapi "
                "access key ini tidak punya izin ke endpoint yang dipakai sekarang "
                "('Access denied, you have no access to this API'). Bandingkan dengan daftar "
                "izin di dashboard Ginee -> Open Platform: endpoint yang terdaftar di sana "
                "memakai prefix /openapi/v3/oms/... sehingga GINEE_API_STYLE=oms_v3 "
                "(GINEE_GET_ORDERS_PATH=/openapi/v3/oms/order/list). Cek juga GINEE_COUNTRY "
                "sesuai region (ID/CN/PH/VN/TH/MY).")
    elif not suggested and "404" in samples:
        hint = ("Gateway Ginee membalas HTTP 404 - Not Found: path endpoint tidak terdaftar. "
                "Yang terdaftar di akun ini adalah prefix /openapi/v3/oms/... "
                "(mis. /openapi/v3/oms/order/list). Set GINEE_API_STYLE=oms_v3 atau "
                "kosongkan GINEE_GET_ORDERS_PATH supaya memakai default.")
    elif not suggested:
        hint = ("Semua mode signature ditolak. Cek GINEE_ACCESS_KEY / GINEE_SECRET_KEY, atau "
                "sesuaikan GINEE_API_STYLE / GINEE_GET_ORDERS_PATH dengan daftar endpoint di "
                "dashboard Ginee (oms_v3 / doc_v2 / legacy_v3).")
    return {
        "probed": True,
        "base_url": cfg["base_url"],
        "path": cfg["get_orders_path"],
        "api_style": api_style,
        "payload_sample": payload,
        "current_auth_mode": cfg["auth_mode"],
        "results": results,
        "suggested_auth_mode": suggested,
        "hint": hint,
    }


@router.post("/sync-orders")
async def ginee_beta_sync_orders(req: SyncOrdersRequest) -> dict:
    _prune_state()
    job = _start_job("sync-orders", None, lambda j: _sync_orders_runner(j, req))
    return {"job_id": job["id"], "kind": job["kind"]}


@router.post("/lookup-orders")
async def ginee_beta_lookup_orders(req: LookupOrdersRequest) -> dict:
    """Cari pesanan dari daftar No. Pesanan / No. Resi, opsional langsung cetak label.

    Mendukung satu nomor maupun massal (mis. 50 No. Pesanan sekaligus). Hasilnya
    memuat status pesanan + status cetak label (PRINTED / NOT_PRINTED) per nomor,
    dan membuat sesi baru sehingga bisa dilanjutkan ke Ambil Label AWB / Proses
    Batch seperti alur Sinkronkan Pesanan.
    """
    _prune_state()
    job = _start_job("lookup-orders", None, lambda j: _lookup_orders_runner(j, req))
    return {"job_id": job["id"], "kind": job["kind"]}


@router.post("/fetch-labels")
async def ginee_beta_fetch_labels(req: FetchLabelsRequest) -> dict:
    _prune_state()
    _require_session(req.session_id)
    job = _start_job("fetch-labels", req.session_id, lambda j: _fetch_labels_runner(j, req))
    return {"job_id": job["id"], "session_id": req.session_id, "kind": job["kind"]}


@router.post("/process-batches")
async def ginee_beta_process_batches(req: ProcessBatchesRequest) -> dict:
    _prune_state()
    _require_session(req.session_id)
    job = _start_job("process-batches", req.session_id, lambda j: _process_batches_runner(j, req))
    return {"job_id": job["id"], "session_id": req.session_id, "kind": job["kind"]}


@router.get("/jobs/{job_id}")
async def ginee_beta_job(job_id: str) -> dict:
    _prune_state()
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Job tidak ditemukan atau sudah kedaluwarsa. Jalankan ulang prosesnya.")
    return {
        "id": job["id"],
        "kind": job["kind"],
        "session_id": job["session_id"],
        "status": job["status"],
        "progress": job["progress"],
        "stage": job["stage"],
        "logs": job["logs"][-200:],
        "result": job["result"],
        "error": job["error"],
    }


@router.get("/batches/{session_id}/zip")
async def ginee_beta_download_zip(session_id: str):
    session = _require_session(session_id)
    out_dir = session.get("output_dir") or ""
    zip_path = os.path.join(out_dir, "Semua_Batch_Resi.zip") if out_dir else ""
    if not zip_path or not os.path.isfile(zip_path):
        raise HTTPException(404, "ZIP belum tersedia. Jalankan 'Proses Batch' dulu.")
    total = len(session.get("batches") or [])
    return FileResponse(
        zip_path,
        media_type="application/zip",
        filename=f"Ginee_Resi_{total}_Batch.zip",
    )


@router.get("/batches/{session_id}/{batch_index}")
async def ginee_beta_download_batch(session_id: str, batch_index: int, inline: int = 0):
    session = _require_session(session_id)
    out_dir = session.get("output_dir") or ""
    batch = next(
        (b for b in (session.get("batches") or []) if int(b.get("index", -1)) == int(batch_index)),
        None,
    )
    if not batch or not out_dir:
        raise HTTPException(404, "Batch tidak ditemukan. Jalankan 'Proses Batch' dulu.")
    path = os.path.join(out_dir, str(batch.get("filename") or ""))
    if not os.path.isfile(path):
        raise HTTPException(404, "File batch sudah dibersihkan. Jalankan ulang 'Proses Batch'.")
    if int(inline or 0):
        return FileResponse(
            path,
            media_type="application/pdf",
            headers={"Content-Disposition": f'inline; filename="{batch["filename"]}"'},
        )
    return FileResponse(path, media_type="application/pdf", filename=str(batch["filename"]))

