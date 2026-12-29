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
  8. Index pesanan aktif (lokal, data/ginee_index.sqlite — lihat ginee_index.py):
     GET  /index/status  -> ringkasan isi index + status worker (bar UI).
     POST /index/refresh -> minta worker menyegarkan index sekarang.
     POST /index/reset   -> kosongkan index (cache, diisi ulang otomatis).
     Worker latar menyegarkannya berkala (GINEE_INDEX_FAST_SECONDS /
     GINEE_INDEX_FULL_SECONDS / GINEE_INDEX_ENABLED) sehingga lookup bisa
     mulai dari index lalu verifikasi live — bukan menyisir Ginee dari nol.

Menghapus fitur ini = hapus folder `routes/` dan `src/features/ginee-api-beta/`.
main.py hanya memuat router ini di dalam blok try/except, jadi aplikasi tetap
jalan normal walau folder `routes/` dihapus.
"""

from __future__ import annotations

import asyncio
import base64
import json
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
from types import SimpleNamespace
from typing import Any, Dict, Iterable, List, Optional, Tuple

import fitz  # PyMuPDF
import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .ginee_index import (
    ACTIVE_STATUSES as INDEX_ACTIVE_STATUSES,
    OrderIndex,
    default_index_path,
    extract_created_ms,
)
from .ginee_v3_client import (
    AUTH_MODES,
    DASHBOARD_MAX_CHUNK_SIZE,
    build_list_order_payload,
    build_oms_batch_get_payload,
    build_oms_fast_print_payload,
    build_oms_list_order_payload,
    build_oms_print_payload,
    build_orders_payload,
    build_print_awb_payload,
    build_print_order_payload,
    collect_pdf_urls,
    dashboard_print_labels,
    describe_error,
    extract_next_cursor,
    extract_orders_page,
    get_config,
    ginee_request,
    is_configured,
    is_dashboard_configured,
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
def _write_batch_files(
    chunks: List[dict],
    pages_by_order: Dict[str, List[bytes]],
    out_dir: str,
    job: Optional[dict] = None,
) -> dict:
    """Tulis satu PDF per batch ke `out_dir` (blocking).

    `chunks` = daftar `{"name": str, "number": Optional[int], "orders": [order]}`;
    urutan chunk dipertahankan. Order tanpa halaman label dilewati di sini dan
    dilaporkan sebagai `missing` oleh pemanggil.
    """
    os.makedirs(out_dir, exist_ok=True)
    batches: List[dict] = []
    files: List[str] = []
    total_chunks = max(1, len(chunks))
    used_numbers: set = set()
    order_no = 0

    for pos, chunk in enumerate(chunks, start=1):
        ready = [
            o for o in (chunk.get("orders") or []) if pages_by_order.get(o["orderId"])
        ]
        if not ready:
            continue
        batch_no = int(chunk.get("number") or pos)
        while batch_no in used_numbers:
            batch_no += 1
        used_numbers.add(batch_no)

        out_doc = fitz.open()
        try:
            for order in ready:
                for page_bytes in pages_by_order.get(order["orderId"], []):
                    src = fitz.open(stream=page_bytes, filetype="pdf")
                    try:
                        out_doc.insert_pdf(src)
                    finally:
                        src.close()
            page_total = out_doc.page_count
            filename = f"Batch_{batch_no:02d}_{len(ready)}_Resi.pdf"
            path = os.path.join(out_dir, filename)
            out_doc.save(path)
        finally:
            out_doc.close()

        raks = [str(o.get("rak")) for o in ready if o.get("rak")]
        batches.append({
            "index": len(batches) + 1,
            "name": str(chunk.get("name") or f"Batch {batch_no}"),
            "filename": filename,
            "count": len(ready),
            "pages": page_total,
            "start_no": order_no + 1,
            "end_no": order_no + len(ready),
            "rak_from": raks[0] if raks else "",
            "rak_to": raks[-1] if raks else "",
            "order_sns": [str(o.get("orderSn") or "") for o in ready],
            "trackings": [str(o.get("trackingNumber") or "") for o in ready],
            "order_ids": [str(o.get("orderId") or "") for o in ready],
        })
        order_no += len(ready)
        files.append(path)
        if job is not None:
            _job_progress(job, 80 + (pos / total_chunks) * 15, f"Menulis batch {pos}/{total_chunks}")
            _job_log(job, f"Batch {batch_no:02d} -> {filename} ({len(ready)} resi, {page_total} halaman)")

    return {"batches": batches, "files": files}


def _write_batches(
    sorted_orders: List[dict],
    pages_by_order: Dict[str, List[bytes]],
    batch_size: int,
    out_dir: str,
    job: Optional[dict] = None,
) -> dict:
    """Tulis file PDF per batch (N resi per file) ke `out_dir` (blocking)."""
    ready = [o for o in sorted_orders if pages_by_order.get(o["orderId"])]
    missing = [o for o in sorted_orders if not pages_by_order.get(o["orderId"])]
    step = max(1, int(batch_size or 1))
    chunks = [
        {"name": f"Batch {pos}", "number": pos, "orders": ready[start:start + step]}
        for pos, start in enumerate(range(0, len(ready), step), start=1)
    ]
    result = _write_batch_files(chunks, pages_by_order, out_dir, job)
    result["missing"] = missing
    return result


def _write_import_batches(
    groups: List[dict],
    pages_by_order: Dict[str, List[bytes]],
    all_orders: List[dict],
    out_dir: str,
    job: Optional[dict] = None,
) -> dict:
    """Tulis PDF per batch mengikuti kelompok import Excel (tanpa potong N resi)."""
    chunks = [
        {"name": g.get("name") or "", "number": g.get("number"), "orders": g.get("orders") or []}
        for g in groups
    ]
    result = _write_batch_files(chunks, pages_by_order, out_dir, job)
    result["missing"] = [o for o in all_orders if not pages_by_order.get(o["orderId"])]
    return result


def _group_orders_for_import_batches(
    orders: List[dict],
    import_batches: List[dict],
) -> List[dict]:
    """Kelompokkan order sesuai batch hasil import Excel.

    Urutan resi di dalam tiap batch mengikuti urutan nomor di kolom A sheet
    (bukan urutan Zona/Rak), karena susunan batch sudah ditentukan di Excel.
    Order yang tidak ada di batch mana pun dikumpulkan di grup terakhir
    "Tanpa Batch" (urut Zona/Rak) supaya tidak ada resi yang hilang.
    """
    key_to_order: Dict[str, dict] = {}
    for order in orders:
        for key in _order_match_keys(order):
            key_to_order.setdefault(key, order)
    groups: List[dict] = []
    assigned: set = set()
    for group in import_batches:
        members: List[dict] = []
        for key in group.get("keys") or []:
            order = key_to_order.get(key)
            if order is None or order["orderId"] in assigned:
                continue
            assigned.add(order["orderId"])
            members.append(order)
        if members:
            groups.append({
                "name": str(group.get("name") or ""),
                "number": group.get("number"),
                "orders": members,
            })
    leftover = [o for o in orders if o["orderId"] not in assigned]
    if leftover:
        groups.append({
            "name": "Tanpa Batch (tidak ada di Excel)",
            "number": None,
            "orders": sorted(leftover, key=_rak_sort_key),
        })
    return groups


def _build_zip(files: List[str], zip_path: str) -> str:
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in files:
            zf.write(path, arcname=os.path.basename(path))
    return zip_path


# Unduhan label dibuat paralel: untuk 1.765 order (1 PDF per order di OMS V3)
# unduhan berurutan + 1 koneksi baru per URL memakan beberapa menit. Satu
# httpx.AsyncClient dipakai bersama (keep-alive) + 6 unduhan sekaligus.
DOWNLOAD_CONCURRENCY = 6


async def _download_pdfs(
    urls: List[str],
    concurrency: int = DOWNLOAD_CONCURRENCY,
) -> Tuple[List[bytes], List[str]]:
    """Unduh banyak PDF label sekaligus; urutan hasil ikut urutan `urls`.

    Return: (daftar bytes yang berhasil, daftar pesan gagal).
    """
    if not urls:
        return [], []
    sem = asyncio.Semaphore(max(1, int(concurrency)))
    out: List[Optional[bytes]] = [None] * len(urls)
    errors: List[str] = []
    async with httpx.AsyncClient(timeout=180.0, follow_redirects=True) as client:
        async def _one(idx: int, url: str) -> None:
            async with sem:
                try:
                    resp = await client.get(url)
                    if resp.status_code >= 400:
                        raise HTTPException(
                            502, f"Unduh PDF gagal (HTTP {resp.status_code}) dari {url[:80]}"
                        )
                    if not resp.content:
                        raise HTTPException(502, f"PDF kosong dari {url[:80]}")
                    out[idx] = resp.content
                except HTTPException as exc:
                    errors.append(str(exc.detail))
                except Exception as exc:
                    errors.append(f"Gagal unduh PDF label: {exc}")

        await asyncio.gather(*[_one(i, u) for i, u in enumerate(urls)])
    return [b for b in out if b], errors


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
# Batas waktu default pencarian live (detik). Nomor yang memang tidak ada di
# Ginee membuat penyisiran menyisir ribuan pesanan + batch-get; tanpa batas
# waktu operator menunggu bermenit-menit. 0 = tanpa batas waktu (perilaku lama).
# Nomor yang belum tersisir sampai batas waktu dilaporkan `unverified` — bukan
# `not_found` — supaya data yang ada tidak pernah diklaim "tidak ditemukan".
LOOKUP_TIME_BUDGET_DEFAULT = 90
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
    *,
    meta: Optional[Dict[str, Any]] = None,
    stop_check: Optional[Any] = None,
    deadline: Optional[float] = None,
) -> List[dict]:
    """Lengkapi order hasil GetOrders V3 dengan detail GetOrder V3 (batch-get).

    Response `POST /openapi/v3/oms/order/list` hanya memuat ringkasan (tanpa
    SKU & tanpa nomor resi). Detail diambil per 100 orderId lewat
    `POST /openapi/v3/oms/order/item/batch-get` lalu digabung ke order
    ringkasannya. QPS batch-get = 5, jadi tiap panggilan diberi jeda.

    `stop_check(details)` (opsional) dipanggil tiap selesai satu panggilan
    batch-get; True = hentikan lebih awal (mis. semua nomor sudah ketemu).
    `deadline` (epoch detik) membatasi total waktu pengambilan detail.
    `meta` (opsional) diisi `timed_out`, `stopped_early`, `complete`.
    """
    order_ids = [str(o.get("orderId")) for o in raw_orders if o.get("orderId")]
    if not order_ids:
        if meta is not None:
            meta.update({"timed_out": False, "stopped_early": False, "complete": True})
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
    timed_out = False
    stopped_early = False
    failed = 0
    for idx, ids in enumerate(chunks):
        if deadline is not None and _now() >= deadline:
            timed_out = True
            _job_log(
                job,
                f"Batas waktu pengambilan detail tercapai — {len(chunks) - idx} dari "
                f"{len(chunks)} panggilan batch-get dilewati.",
                "warn",
            )
            break
        payload = build_oms_batch_get_payload(cfg, ids)
        try:
            status_code, parsed, raw_text = await ginee_request(
                cfg, cfg["batch_get_path"], payload
            )
        except Exception as exc:
            failed += 1
            _job_log(job, f"  batch-get {idx + 1}/{len(chunks)} gagal: {exc}", "warn")
            continue
        if not looks_like_success(status_code, parsed):
            failed += 1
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
        if stop_check is not None:
            try:
                if stop_check(details):
                    stopped_early = True
                    _job_log(
                        job,
                        "Semua nomor yang dicari sudah ketemu — pengambilan detail dihentikan.",
                        "ok",
                    )
                    break
            except Exception as exc:  # pragma: no cover - defensif
                _job_log(job, f"Pemeriksaan detail dilewati: {exc}", "warn")
        await asyncio.sleep(0.25)   # QPS batch-get = 5

    if meta is not None:
        meta.update({
            "timed_out": timed_out,
            "stopped_early": stopped_early,
            "complete": not timed_out and not stopped_early and failed == 0,
            "fetched": len(details),
        })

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
    *,
    meta: Optional[Dict[str, Any]] = None,
    stop_check: Optional[Any] = None,
    deadline: Optional[float] = None,
) -> Tuple[List[dict], Optional[int], int]:
    """Tarik pesanan lewat GetOrders V3 (POST /openapi/v3/oms/order/list).

    Parameter yang teruji langsung ke Ginee:
      createSince + createTo (wajib), size (maks 100), orderStatus,
      nextCursor string ("epochMs#orderId").

    `enrich=False` mengembalikan baris ringkas saja (tanpa batch-get) — dipakai
    job lookup yang memilih sendiri pesanan mana yang perlu diambil detailnya.

    Opsional (dipakai job lookup supaya nomor yang tidak ada tidak lama dicari):
      * `stop_check(raw_orders)` dipanggil tiap selesai satu halaman; True =
        penyisiran dihentikan lebih awal (semua nomor sudah ketemu).
      * `deadline` (epoch detik) = batas waktu; halaman berikutnya dilewati bila
        sudah lewat.
      * `meta` diisi status penyisiran (`exhausted` = daftar habis alami,
        `stopped_early` = dihentikan `stop_check`, `timed_out` = batas waktu).
    """
    window = _list_order_time_window(job, date_from_ms, date_to_ms, style="oms_v3")
    raw_orders: List[dict] = []
    cursor: Optional[Any] = None
    pages = 0
    drained = False
    stopped_early = False
    timed_out = False

    while True:
        if deadline is not None and _now() >= deadline:
            timed_out = True
            _job_log(job, "Batas waktu penyisiran tercapai — sisiran dihentikan.", "warn")
            break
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
            drained = True
            break

        raw_orders.extend(page_orders)
        pages += 1
        _job_progress(job, min(5 + pages * 4, 60), f"Menarik pesanan... {len(raw_orders):,}")
        _job_log(
            job,
            f"Halaman {pages}: {len(page_orders):,} pesanan (terkumpul {len(raw_orders):,}; "
            f"nextCursor={'ada' if cursor else 'tidak ada'})",
        )

        if stop_check is not None:
            try:
                if stop_check(raw_orders):
                    stopped_early = True
                    _job_log(
                        job,
                        "Semua nomor yang dicari sudah ketemu — penyisiran dihentikan lebih awal.",
                        "ok",
                    )
                    break
            except Exception as exc:  # pragma: no cover - defensif
                _job_log(job, f"Pemeriksaan hasil sisiran dilewati: {exc}", "warn")
        if len(raw_orders) >= max_orders:
            _job_log(job, f"Batas maksimum {max_orders:,} pesanan tercapai.", "warn")
            break
        if not cursor:
            drained = True
            break
        if pages >= LIST_ORDER_MAX_PAGES:
            _job_log(job, f"Batas {LIST_ORDER_MAX_PAGES} halaman tercapai — dihentikan.", "warn")
            break
        await asyncio.sleep(0.25)   # QPS GetOrders V3 = 5

    raw_orders = raw_orders[:max_orders]
    if meta is not None:
        meta.update({
            "exhausted": drained,
            "stopped_early": stopped_early,
            "timed_out": timed_out,
            "pages": pages,
        })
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
    if mode == "live":
        # Pesanan hasil sinkronisasi ikut memperkaya index lookup.
        _index_upsert_orders([
            o for o in unique_orders
            if str(o.get("status") or "").upper() in INDEX_ACTIVE_STATUSES
        ])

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
# Index pesanan aktif (SQLite lokal) — sumber data lookup cepat
#
# GetOrders V3 tidak punya filter cari dan hanya bisa disisir urut waktu
# (100/halaman, ±1 dtk/halaman), jadi lookup "menyisir lalu mencocokkan".
# Index menyimpan pesanan aktif (READY_TO_SHIP / PAID / PENDING_PAYMENT)
# jendela GINEE_INDEX_WINDOW_HOURS (default 30 jam) terakhir ke
# data/ginee_index.sqlite (lihat ginee_index.py), diperbarui worker latar:
#   * incremental tiap GINEE_INDEX_FAST_SECONDS (default 120 dtk) untuk
#     READY_TO_SHIP + PENDING_PAYMENT sejak watermark - 10 menit -> 1-2 hal.
#   * penuh tiap GINEE_INDEX_FULL_SECONDS (default 900 dtk) untuk
#     READY_TO_SHIP + PAID -> pesanan yang tidak muncul lagi ditandai
#     missing_since (mis. sudah pindah ke SHIPPING) sehingga daftar "siap
#     kirim" menyusut sendiri. Detail (No. Resi/No. paket) lewat batch-get
#     hanya untuk pesanan baru / yang belum punya No. Resi.
# Lookup memakai index hanya untuk menemukan KANDIDAT; status & detail pesanan
# tetap diverifikasi live ke Ginee (batch-get) — lihat `_lookup_orders_runner`.
# Index bisa dimatikan: GINEE_INDEX_ENABLED=0 (lookup kembali menyisir penuh).
# ---------------------------------------------------------------------------
INDEX_FAST_STATUSES = ("READY_TO_SHIP", "PENDING_PAYMENT")
# PENDING_PAYMENT ikut sisiran penuh (volumenya kecil, ±300/hari) supaya baris
# yang sudah dibayar/dibatalkan keluar dari daftar aktif.
INDEX_FULL_STATUSES = ("READY_TO_SHIP", "PAID", "PENDING_PAYMENT")

_INDEX: Optional[OrderIndex] = None
_INDEX_TASK: Optional[asyncio.Task] = None
_INDEX_STATE: Dict[str, Any] = {
    "last_run": None,
    "last_mode": None,
    "last_duration": None,
    "last_result": None,
    "last_error": "",
    "next_run": None,
    "wake": False,
    "runs": 0,
    "fail": 0,
}


def _index_env_int(name: str, default: int) -> int:
    try:
        return max(1, int(os.getenv(name) or default))
    except (TypeError, ValueError):
        return default


def _index_enabled() -> bool:
    return (os.getenv("GINEE_INDEX_ENABLED") or "1").strip().lower() not in (
        "0", "false", "no", "off",
    )


def _index_get() -> OrderIndex:
    """Index lokal (dibuat malas pada pemakaian pertama)."""
    global _INDEX
    if _INDEX is None:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        _INDEX = OrderIndex(default_index_path(root))
    return _INDEX


def _index_upsert_orders(
    orders: List[dict],
    *,
    scanned_status: Optional[str] = None,
    created: Optional[Dict[str, int]] = None,
) -> int:
    """Simpan pesanan ke index. Tidak pernah melempar — index hanya cache."""
    try:
        return _index_get().upsert(orders, scanned_status=scanned_status, created_ms=created)
    except Exception as exc:  # pragma: no cover - defensif
        print(f"[GINEE BETA] Index lokal gagal diperbarui: {exc}")
        return 0


def _user_job_active() -> bool:
    """True bila ada job operator (sync / lookup / label / batch) yang berjalan.

    Worker index memakai ini untuk MENGALAH: kuota QPS Ginee terbatas (5/detik),
    jadi penyegaran index ditunda selama operator sedang menjalankan job.
    """
    for job in list(_JOBS.values()):
        if str(job.get("kind") or "") == "index-worker":
            continue
        if job.get("status") in ("queued", "running"):
            return True
    return False


async def _index_refresh_once(full: bool) -> dict:
    """Satu putaran penyegaran index (dipakai worker latar & POST /index/refresh).

    `full=True`  : sisir penuh jendela 48 jam untuk READY_TO_SHIP + PAID lalu
                   tandai baris yang tidak muncul lagi (missing_since).
    `full=False` : incremental sejak watermark - 10 menit untuk READY_TO_SHIP +
                   PENDING_PAYMENT saja (1-2 halaman).
    """
    cfg = get_config()
    if not is_configured(cfg):
        raise HTTPException(400, "Kredensial Ginee belum diset — index tidak bisa disegarkan.")
    idx = _index_get()
    started = _now()
    until_ms = int(started * 1000)
    # Data nyata 28-12-2026: READY_TO_SHIP 24 jam = 6.967 pesanan (70 halaman,
    # ± 83 dtk) dan 48 jam = 7.161 — hampir semuanya dibuat < 24 jam terakhir.
    # Batas 12.000 dipakai supaya sisiran tidak terpotong (kalau terpotong,
    # order TERBARU yang justru paling sering dicari jadi tidak masuk index,
    # karena GetOrders V3 mengurutkan dari createAt terlama).
    window_ms = _index_env_int("GINEE_INDEX_WINDOW_HOURS", 30) * 3600 * 1000
    window_start = until_ms - window_ms
    cap = _index_env_int("GINEE_INDEX_MAX_ORDERS", 12000)
    enrich_max = _index_env_int("GINEE_INDEX_ENRICH_MAX", 600)
    statuses = INDEX_FULL_STATUSES if full else INDEX_FAST_STATUSES

    # Job "bayangan" supaya _fetch_orders_oms/_enrich_orders_oms bisa menulis log
    # progres seperti job biasa (log-nya hanya ke stdout server).
    job: dict = {
        "id": "index-worker", "kind": "index-worker", "session_id": None,
        "status": "running", "progress": 0, "stage": "Menyegarkan index pesanan...",
        "logs": [], "result": None, "error": None, "created": started, "finished": None,
    }
    per_status: Dict[str, int] = {}
    upserted = 0
    missing_marked = 0
    pages_total = 0
    errors: List[str] = []
    deferred = False

    for status in statuses:
        if _user_job_active():
            deferred = True
            break
        scan_started = _now()
        since_ms = window_start
        if not full:
            watermark = idx.get_watermark(status)
            if watermark:
                since_ms = max(window_start, int((watermark - 600) * 1000))
        try:
            raw, _total, pages = await _fetch_orders_oms(
                cfg, job, SimpleNamespace(status=status), 100, cap,
                since_ms, until_ms, enrich=False,
            )
        except Exception as exc:
            errors.append(f"{status}: {getattr(exc, 'detail', exc)}")
            continue
        pages_total += pages
        raw = [x for x in raw if isinstance(x, dict)]
        capped = len(raw) >= cap
        # No. Resi & No. paket hanya ada di detail (batch-get). Supaya tidak
        # memanggil batch-get untuk ribuan pesanan di tiap putaran, hanya baris
        # BARU atau yang belum punya No. Resi yang diambil detailnya.
        ids = [str(x.get("orderId") or "") for x in raw]
        try:
            known_tracking = idx.tracking_map(ids)
        except Exception:
            known_tracking = {}
        need_ids = [oid for oid in ids if oid and not known_tracking.get(oid)]
        if need_ids and (status == "READY_TO_SHIP" or len(need_ids) <= enrich_max):
            need_set = set(need_ids)
            need_raw = [x for x in raw if str(x.get("orderId") or "") in need_set]
            try:
                merged_detail = await _enrich_orders_oms(cfg, job, need_raw)
            except Exception as exc:
                merged_detail = []
                _job_log(job, f"Detail {status} gagal diambil: {exc}", "warn")
            detail_by_id = {
                str(x.get("orderId") or ""): x
                for x in merged_detail
                if isinstance(x, dict) and x.get("orderId")
            }
            raw = [detail_by_id.get(str(x.get("orderId") or ""), x) for x in raw]
        created = {
            str(x.get("orderId") or ""): extract_created_ms(x)
            for x in raw if x.get("orderId")
        }
        orders = [normalize_order(x) for x in raw]
        upserted += _index_upsert_orders(orders, scanned_status=status, created=created)
        if full and not capped:
            try:
                missing_marked += idx.mark_missing(status, scan_started)
            except Exception as exc:
                errors.append(f"missing {status}: {exc}")
        if not full:
            try:
                idx.set_watermark(status, scan_started)
            except Exception as exc:
                errors.append(f"watermark {status}: {exc}")
        elif not capped:
            # Sisiran penuh juga memajukan watermark supaya sisiran incremental
            # berikutnya mulai dari sini (bukan menyisir ulang 30 jam).
            try:
                idx.set_watermark(status, scan_started)
            except Exception:
                pass
        per_status[status] = len(orders)

    try:
        pruned = idx.prune(_index_env_int("GINEE_INDEX_RETENTION_DAYS", 5))
    except Exception:
        pruned = 0
    if errors and not per_status and not deferred:
        raise RuntimeError("; ".join(errors))

    return {
        "mode": "full" if full else "incremental",
        "statuses": per_status,
        "pages": pages_total,
        "scanned": sum(per_status.values()),
        "upserted": upserted,
        "missing_marked": missing_marked,
        "pruned": pruned,
        "errors": errors,
        "deferred": deferred,
        "duration": round(_now() - started, 2),
    }


async def _index_worker() -> None:
    """Worker latar index pesanan aktif (satu per proses backend)."""
    await asyncio.sleep(8)   # beri waktu server selesai start
    last_run = 0.0
    while True:
        try:
            if not _index_enabled():
                await asyncio.sleep(30)
                continue
            now = _now()
            fast_s = _index_env_int("GINEE_INDEX_FAST_SECONDS", 120)
            full_s = max(fast_s, _index_env_int("GINEE_INDEX_FULL_SECONDS", 900))
            wake = bool(_INDEX_STATE.pop("wake", False))
            due_full = (now - last_run) >= full_s
            due_fast = wake or (now - last_run) >= fast_s
            if not (due_fast or due_full):
                wait = fast_s - (now - last_run)
                _INDEX_STATE["next_run"] = now + max(1.0, wait)
                await asyncio.sleep(min(max(1.0, wait), 5.0))
                continue
            if not is_configured(get_config()):
                _INDEX_STATE["last_error"] = (
                    "Kredensial Ginee belum diset — index belum bisa disegarkan."
                )
                _INDEX_STATE["next_run"] = now + 60
                await asyncio.sleep(30)
                continue
            if _user_job_active():
                # Operator sedang menjalankan job — jangan berebut kuota QPS Ginee.
                _INDEX_STATE["next_run"] = now + 5
                await asyncio.sleep(3)
                continue
            result = await _index_refresh_once(full=due_full)
            finished = _now()
            if result.get("deferred") and not result.get("statuses"):
                _INDEX_STATE["next_run"] = finished + 3
                await asyncio.sleep(3)
                continue
            last_run = finished
            _INDEX_STATE.update({
                "last_run": finished,
                "last_mode": result.get("mode"),
                "last_duration": result.get("duration"),
                "last_result": result,
                "last_error": "; ".join(result.get("errors") or []),
                "next_run": finished + fast_s,
                "runs": int(_INDEX_STATE.get("runs") or 0) + 1,
                "fail": 0,
            })
            print(
                f"[GINEE BETA] Index {result.get('mode')}: "
                + ", ".join(f"{k}={v}" for k, v in (result.get("statuses") or {}).items())
                + f" (+{result.get('missing_marked', 0)} pindah status, "
                f"{result.get('duration')} dtk)"
            )
            await asyncio.sleep(1.0)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            fails = int(_INDEX_STATE.get("fail") or 0) + 1
            backoff = min(300, 15 * (2 ** min(fails, 4)))
            _INDEX_STATE.update({
                "fail": fails,
                "last_error": f"{type(exc).__name__}: {getattr(exc, 'detail', exc)}",
                "next_run": _now() + backoff,
            })
            print(f"[GINEE BETA] Index gagal disegarkan (coba lagi {backoff} dtk): {exc}")
            await asyncio.sleep(backoff)


def _ensure_index_worker() -> None:
    """Pastikan worker index berjalan (dipanggil dari endpoint — aman berulang)."""
    global _INDEX_TASK
    if not _index_enabled():
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if _INDEX_TASK is None or _INDEX_TASK.done() or _INDEX_TASK.get_loop() is not loop:
        _INDEX_TASK = loop.create_task(_index_worker())


def _index_status_payload() -> dict:
    """Ringkasan index + status worker untuk GET /index/status (bar UI)."""
    now = _now()
    try:
        stored = _index_get().stats()
    except Exception as exc:
        return {
            "enabled": _index_enabled(), "path": "", "total": 0, "active": 0,
            "missing": 0, "by_status": {}, "moved_by_status": {},
            "last_update": None, "last_run": None, "last_run_ago": None,
            "worker_running": False, "error": f"{type(exc).__name__}: {exc}",
        }
    last_run = _INDEX_STATE.get("last_run")
    next_run = _INDEX_STATE.get("next_run")
    payload = dict(stored)
    payload.update({
        "enabled": _index_enabled(),
        "worker_running": bool(_INDEX_TASK is not None and not _INDEX_TASK.done()),
        "last_run": last_run,
        "last_run_ago": round(now - float(last_run), 1) if last_run else None,
        "last_mode": _INDEX_STATE.get("last_mode"),
        "last_duration": _INDEX_STATE.get("last_duration"),
        "last_result": _INDEX_STATE.get("last_result"),
        "next_run_in": round(max(0.0, float(next_run) - now), 1) if next_run else None,
        "runs": int(_INDEX_STATE.get("runs") or 0),
        "error": str(_INDEX_STATE.get("last_error") or ""),
        "intervals": {
            "fast_seconds": _index_env_int("GINEE_INDEX_FAST_SECONDS", 120),
            "full_seconds": _index_env_int("GINEE_INDEX_FULL_SECONDS", 900),
            "window_hours": _index_env_int("GINEE_INDEX_WINDOW_HOURS", 30),
            "retention_days": _index_env_int("GINEE_INDEX_RETENTION_DAYS", 5),
            "max_orders": _index_env_int("GINEE_INDEX_MAX_ORDERS", 12000),
            "enrich_max": _index_env_int("GINEE_INDEX_ENRICH_MAX", 600),
        },
        "statuses": {"fast": list(INDEX_FAST_STATUSES), "full": list(INDEX_FULL_STATUSES)},
    })
    return payload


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
    """Gabungkan `keywords` + `raw_text` + `batches` menjadi daftar unik.

    Urutan dipertahankan: nomor dari `batches` (import Excel) ikut jadi kata
    kunci pencarian sehingga data Excel dan tempelan manual lewat jalur sama.
    """
    pieces: List[str] = [str(x) for x in (req.keywords or [])]
    if req.raw_text:
        pieces.extend(_LOOKUP_KEYWORD_SPLIT_RE.split(str(req.raw_text)))
    for group in getattr(req, "batches", None) or []:
        pieces.extend(str(x) for x in (getattr(group, "keywords", None) or []))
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


def _lookup_row(
    keyword: str,
    matched_by: str,
    order: Optional[dict],
    batch: str = "",
) -> dict:
    """Satu baris laporan hasil pencarian untuk satu kata kunci."""
    order = order or {}
    return {
        "keyword": keyword,
        "matched_by": matched_by,
        "batch": batch,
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
      0. Fase index (bila use_index=True): cari kandidat orderId di index lokal
         (data/ginee_index.sqlite — milidetik) lalu verifikasi live lewat
         batch-get. Kata kunci yang tidak ada di index lanjut ke langkah 1,
         dan hasil akhirnya ditandai `lookup_source` (index / index+live /
         live) + `index_age_seconds`.
      1. Sisir GetOrders V3 pada rentang Tanggal Dari/Sampai (tanpa batch-get),
         halaman demi halaman ke `live_index` (+ No. Resi dari index lokal).
         Penyisiran BERHENTI lebih awal begitu semua nomor ketemu.
      2. Cocokkan kata kunci ke orderId / No. Pesanan marketplace / No. Resi /
         No. paket.
      3. Bila masih ada yang belum ketemu DAN filter status bukan ALL -> sisir
         ulang otomatis dengan Semua Status (batas LOOKUP_FALLBACK_MAX_ORDERS).
         Contoh nyata 27-12-2026: 10 nomor yang dicari semuanya berstatus PAID
         sehingga 0 ketemu saat menyisir READY_TO_SHIP.
      4. Bila masih ada yang belum ketemu -> batch-get HANYA pesanan yang
         No. Resi-nya belum diketahui (per 100, berhenti begitu semua nomor
         ketemu) lalu cocokkan ke No. Resi (logisticsInfos[]).
         `time_budget_seconds` (default LOOKUP_TIME_BUDGET_DEFAULT) membatasi
         total waktu: bila habis sebelum sisiran selesai, sisa nomor masuk
         `unverified` dan `not_found` dibiarkan kosong (tidak pernah mengklaim
         "tidak ditemukan" untuk nomor yang belum tersisir tuntas).
      5. Bila sudah ketemu tanpa batch-get -> ambil detail order yang ketemu
         saja untuk SKU, No. Resi, dan status cetak label (printInfo).
      6. Buat sesi berisi order yang ketemu (bisa dipakai Ambil Label AWB /
         Proses Batch seperti biasa). Dengan `auto_labels` kedua job itu
         dijalankan langsung di sini — kecuali order yang belum diproses
         (PAID / PENDING_PAYMENT) atau belum punya No. Resi.
      7. `batches` (import Excel: nama sheet + nomor kolom A) ikut jadi kata
         kunci pencarian, dicatat di sesi sebagai `import_batches` (dipakai
         "Proses & Buat Batch" untuk mengelompokkan file PDF), dan dilaporkan
         per batch di `batch_summary`.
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
    rows: List[dict] = []
    unresolved: List[str] = []
    by_id: Dict[str, dict] = {}
    status_used = (req.status or "ALL").strip() or "ALL"
    status_fallback = False            # True bila otomatis disisir ulang dengan ALL
    lookup_source = "live"             # live | index | index+live | mock
    index_age_seconds: Optional[float] = None
    index_rows: List[dict] = []        # baris hasil index (sudah diverifikasi live)
    index_by_id: Dict[str, dict] = {}  # detail pesanan hasil verifikasi live
    pending = list(keywords)           # kata kunci yang masih perlu disisir live
    # "Tidak ditemukan" hanya boleh diklaim bila penyisiran selesai penuh
    # (`search_complete`); nomor yang belum tersisir tuntas masuk `unverified`.
    search_complete = True
    budget_exceeded = False
    budget_seconds = max(0, int(getattr(req, "time_budget_seconds", 0) or 0))

    # Batch dari import Excel: nama sheet + daftar nomor (kolom A).
    kw_batch: Dict[str, str] = {}
    batch_groups: List[dict] = []
    for _idx, _group in enumerate(getattr(req, "batches", None) or []):
        _name = str(getattr(_group, "name", "") or f"Batch {_idx + 1}").strip()
        _keys: List[str] = []
        _seen_keys: set = set()
        for _raw_kw in (getattr(_group, "keywords", None) or []):
            _norm_kw = _norm_text(str(_raw_kw or "").strip())
            if not _norm_kw or _norm_kw in _seen_keys:
                continue
            _seen_keys.add(_norm_kw)
            _keys.append(_norm_kw)
            kw_batch.setdefault(_norm_kw, _name)
        if _keys:
            batch_groups.append({
                "name": _name,
                "number": getattr(_group, "number", None),
                "keys": _keys,
            })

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
        lookup_source = "mock"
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

        # ---- Fase 1: kandidat dari index lokal (milidetik) lalu verifikasi live.
        # Index hanya menunjukkan orderId kandidat; status & No. Resi tetap
        # diambil live lewat batch-get supaya hasilnya real-time. Kata kunci
        # yang tidak ada di index tetap disisir langsung (fase 2 di bawah),
        # jadi index tidak pernah membuat "tidak ditemukan" palsu.
        if api_style == "oms_v3" and bool(getattr(req, "use_index", True)) and pending:
            index_hits: List[Tuple[str, str, str]] = []
            try:
                _ensure_index_worker()
                idx_stats = _index_get().stats()
                if idx_stats.get("last_update"):
                    index_age_seconds = round(
                        max(0.0, _now() - float(idx_stats["last_update"])), 1
                    )
                index_hits = _index_get().lookup(pending)
            except Exception as exc:
                _job_log(job, f"Index lokal tidak bisa dibaca (dilewati): {exc}", "warn")
            if index_hits:
                cand_ids: List[str] = []
                for _kw, oid, _kind in index_hits:
                    if oid not in cand_ids:
                        cand_ids.append(oid)
                age_text = "-" if index_age_seconds is None else f"{index_age_seconds:.0f} dtk"
                _job_log(
                    job,
                    f"Index lokal: {len(index_hits):,} dari {len(pending):,} nomor ada kandidat "
                    f"({len(cand_ids):,} pesanan, index umur {age_text}) — verifikasi live ke Ginee ...",
                    "info",
                )
                try:
                    verified_raw = await _enrich_orders_oms(
                        cfg, job, [{"orderId": oid} for oid in cand_ids]
                    )
                except Exception as exc:
                    verified_raw = []
                    _job_log(job, f"Verifikasi live gagal: {exc}", "warn")
                # batch-get yang tanpa detail hanya berisi {"orderId": ...} -> buang
                verified = [
                    normalize_order(x) for x in verified_raw
                    if isinstance(x, dict) and len(x.keys()) > 1
                ]
                if verified:
                    hit_rows, _still = _lookup_resolve(pending, _lookup_build_index(verified))
                    index_rows = hit_rows
                    index_by_id = {str(o.get("orderId") or ""): o for o in verified}
                    hit_keywords = {row["keyword"] for row in hit_rows}
                    pending = [kw for kw in keywords if kw not in hit_keywords]
                    lookup_source = "index" if not pending else "index+live"
                    _job_log(
                        job,
                        f"Verifikasi live: {len(hit_rows):,} nomor ketemu"
                        + (" — sisanya disisir langsung ke Ginee." if pending else
                           " — semua nomor ketemu, Ginee tidak perlu disisir."),
                        "ok",
                    )
                    # Status terbaru (mis. sudah pindah ke SHIPPING) ikut disimpan.
                    _index_upsert_orders(verified)

        # ---- Fase 2: sisir Ginee langsung (hemat waktu) ------------------
        # `live_index` dibangun bertahap dari tiap halaman yang masuk dan
        # memakai No. Resi yang sudah diketahui index lokal, sehingga:
        #   * penyisiran berhenti begitu semua nomor ketemu (nomor yang sudah
        #     dapat tidak membuat operator menunggu sisiran habis);
        #   * order yang No. Resi-nya sudah ada di index tidak perlu batch-get
        #     ulang, sisanya diambil per 100 sampai semua nomor ketemu.
        # `time_budget_seconds` membatasi total waktu. Bila waktu / batas
        # pesanan habis sebelum sisiran selesai, sisa nomor dilaporkan
        # `unverified` (BUKAN `not_found`) supaya tidak pernah ada klaim
        # "tidak ditemukan" yang salah.
        deadline = (_now() + budget_seconds) if budget_seconds > 0 else None
        live_index: Dict[str, Tuple[str, str]] = {}
        absorbed_ids: set = set()
        enrich_seen: set = set()
        enrich_pending: List[dict] = []
        detailed_ids: set = set()

        def _out_of_time() -> bool:
            return deadline is not None and _now() >= deadline

        def _absorb(items: List[dict], refresh: bool = False) -> None:
            """Masukkan order ke `live_index` (+ No. Resi yang sudah ada di index).

            `refresh=True` dipakai untuk order yang detailnya baru masuk lewat
            batch-get supaya kunci No. Resi / No. paketnya ikut terdaftar.
            """
            fresh: List[dict] = []
            seen_here: set = set()
            for item in items:
                if not isinstance(item, dict):
                    continue
                oid_raw = str(item.get("orderId") or "").strip()
                if not oid_raw or oid_raw in seen_here:
                    continue
                if not refresh and oid_raw in absorbed_ids:
                    continue
                seen_here.add(oid_raw)
                absorbed_ids.add(oid_raw)
                fresh.append(item)
            if not fresh:
                return
            known: Dict[str, str] = {}
            if _index_enabled():
                try:
                    known = _index_get().tracking_map([str(x.get("orderId")) for x in fresh])
                except Exception:
                    known = {}
            for item in fresh:
                order = normalize_order(item)
                oid = str(order.get("orderId") or "")
                if not oid:
                    continue
                if not str(order.get("trackingNumber") or "").strip():
                    order["trackingNumber"] = known.get(oid, "") or ""
                    if not order["trackingNumber"] and oid not in enrich_seen:
                        enrich_seen.add(oid)
                        enrich_pending.append(item)
                for norm_key, kind in _lookup_order_keys(order):
                    live_index.setdefault(norm_key, (oid, kind))

        def _still_open() -> List[str]:
            return [kw for kw in pending if _norm_text(kw) not in live_index]

        async def _scan(status_value: str, cap: int) -> Tuple[List[dict], int]:
            """Sisir satu jendela tanggal dengan filter status tertentu."""
            nonlocal budget_exceeded, search_complete
            scan_req = _StatusOverride(req, status_value)
            meta: Dict[str, Any] = {}
            if api_style == "legacy_v3":
                r_orders, _t, r_pages = await _fetch_orders_legacy(
                    cfg, job, scan_req, page_size, cap, date_from_ms, date_to_ms
                )
                meta["exhausted"] = len(r_orders) < cap
            elif api_style == "oms_v3":
                state = {"n": 0}

                def _stop_check(acc: List[dict]) -> bool:
                    fresh = acc[state["n"]:]
                    state["n"] = len(acc)
                    _absorb(fresh)
                    return not _still_open()

                r_orders, _t, r_pages = await _fetch_orders_oms(
                    cfg, job, scan_req, page_size, cap, date_from_ms, date_to_ms,
                    enrich=False, meta=meta, stop_check=_stop_check, deadline=deadline,
                )
            else:
                r_orders, _t, r_pages = await _fetch_orders_doc(
                    cfg, job, scan_req, page_size, cap, date_from_ms, date_to_ms
                )
                meta["exhausted"] = len(r_orders) < cap
            orders = [x for x in r_orders if isinstance(x, dict)]
            _absorb(orders)
            if meta.get("timed_out"):
                budget_exceeded = True
                search_complete = False
            elif not meta.get("exhausted") and not meta.get("stopped_early"):
                # Berhenti di batas pesanan / batas halaman: sisa daftar belum tersisir.
                search_complete = False
            return orders, r_pages

        if pending:
            _job_log(
                job,
                f"Menyisir pesanan Ginee (status={status_used}, maks {max_orders:,}, "
                f"{page_size}/halaman"
                + (f", batas waktu {budget_seconds} dtk" if deadline else "")
                + ") untuk dicocokkan dengan daftar nomor ...",
                "info",
            )
            raw_orders, scanned_pages = await _scan(status_used, max_orders)
        else:
            raw_orders, scanned_pages = [], 0
            _job_log(
                job,
                "Semua nomor sudah ketemu dari index — Ginee tidak perlu disisir.",
                "ok",
            )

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

        live_rows, unresolved = _lookup_resolve(pending, live_index)
        rows = index_rows + live_rows
        _job_log(
            job,
            f"Cocok dari daftar pesanan: {len(live_rows):,} kata kunci ketemu, "
            f"{len(unresolved):,} belum.",
            "info",
        )

        # Status selain ALL bisa menyembunyikan pesanan yang dicari: 27-12-2026
        # 10 nomor berstatus PAID (sudah dibayar, belum diproses) tidak masuk
        # filter READY_TO_SHIP sehingga hasilnya 0. Bila masih ada yang belum
        # ketemu, sisir ulang otomatis dengan Semua Status (batas lebih besar).
        if unresolved and status_used.upper() != "ALL" and _out_of_time():
            budget_exceeded = True
            search_complete = False
            _job_log(
                job,
                f"Batas waktu {budget_seconds} dtk tercapai sebelum menyisir Semua Status — "
                f"{len(unresolved):,} nomor belum terverifikasi.",
                "warn",
            )
        elif unresolved and status_used.upper() != "ALL":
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
            live_rows, unresolved = _lookup_resolve(pending, live_index)
            rows = index_rows + live_rows
            _job_log(
                job,
                f"Setelah menyisir Semua Status: {len(live_rows):,} kata kunci ketemu, "
                f"{len(unresolved):,} belum.",
                "info",
            )

        # No. Resi & No. paket tidak ada di response ListOrder V3 -> cocokkan
        # lewat batch-get. Hanya order yang No. Resi-nya belum diketahui yang
        # perlu diambil detailnya (yang sudah ada di index ikut dicocokkan di
        # atas), per 100 order, dan berhenti begitu semua nomor ketemu / waktu
        # habis supaya nomor yang memang tidak ada tidak lama dicari.
        if unresolved and api_style == "oms_v3" and enrich_pending:
            if _out_of_time():
                budget_exceeded = True
                search_complete = False
                _job_log(
                    job,
                    f"Batas waktu {budget_seconds} dtk tercapai sebelum mencocokkan No. Resi — "
                    f"{len(unresolved):,} nomor belum terverifikasi.",
                    "warn",
                )
            else:
                _job_log(
                    job,
                    f"{len(unresolved):,} kata kunci belum ketemu — mencocokkan No. Resi lewat "
                    f"batch-get untuk {len(enrich_pending):,} pesanan yang No. Resi-nya belum "
                    f"diketahui ...",
                    "info",
                )
                enrich_meta: Dict[str, Any] = {}
                detail_state = {"n": 0}

                def _detail_check(details: Dict[str, dict]) -> bool:
                    values = list(details.values())
                    fresh = values[detail_state["n"]:]
                    detail_state["n"] = len(values)
                    if fresh:
                        detailed_ids.update(str(x.get("orderId") or "") for x in fresh)
                        _absorb(fresh, refresh=True)
                    return not _still_open()

                merged = await _enrich_orders_oms(
                    cfg, job, list(enrich_pending),
                    meta=enrich_meta, stop_check=_detail_check, deadline=deadline,
                )
                merged_by_id = {
                    str(x.get("orderId") or ""): x
                    for x in merged
                    if isinstance(x, dict) and x.get("orderId")
                }
                raw_orders = [
                    merged_by_id.get(str(x.get("orderId") or ""), x) for x in raw_orders
                ]
                raw_by_id = {
                    str(x.get("orderId") or ""): x for x in raw_orders if x.get("orderId")
                }
                scanned = [normalize_order(x) for x in raw_orders]
                live_rows, unresolved = _lookup_resolve(pending, live_index)
                rows = index_rows + live_rows
                _job_log(
                    job,
                    f"Setelah cocok No. Resi: {len(live_rows):,} kata kunci ketemu, "
                    f"{len(unresolved):,} belum.",
                    "info",
                )
                if enrich_meta.get("timed_out"):
                    budget_exceeded = True
                    search_complete = False
                if not enrich_meta.get("complete", False):
                    search_complete = False

        # Semua sudah ketemu dari daftar -> ambil detail hanya untuk order tersebut
        # supaya kolom No. Resi & status cetak label ikut terisi.
        if live_rows and api_style == "oms_v3":
            wanted: List[str] = []
            for row in rows:
                oid = row["orderId"]
                if oid in detailed_ids or oid in wanted or oid not in raw_by_id:
                    continue
                wanted.append(oid)
            need = [raw_by_id[oid] for oid in wanted]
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
                detailed_ids.update(detail_by_id.keys())
                scanned = [
                    detail_by_id.get(str(o.get("orderId") or ""), o) for o in scanned
                ]
                _absorb(list(detail_by_id.values()), refresh=True)
                live_rows, unresolved = _lookup_resolve(pending, live_index)
                rows = index_rows + live_rows

        by_id = {**index_by_id, **{str(o.get("orderId") or ""): o for o in scanned}}
        if pending and scanned and api_style == "oms_v3":
            # Hasil sisiran langsung ikut memperkaya index (hanya status aktif;
            # sisiran ALL bisa memuat ribuan pesanan SHIPPING yang tidak perlu).
            _index_upsert_orders([
                o for o in scanned
                if str(o.get("status") or "").upper() in INDEX_ACTIVE_STATUSES
            ])
        _job_progress(job, 75, "Menyusun hasil pencarian...")

    # Baris hasil diurutkan sesuai urutan nomor yang ditempel operator
    # (gabungan baris index + baris sisiran langsung).
    _kw_pos = {kw: pos for pos, kw in enumerate(keywords)}
    rows = sorted(rows, key=lambda row: _kw_pos.get(row.get("keyword"), len(keywords)))

    # "Tidak ditemukan" hanya untuk nomor yang penyisirannya benar-benar
    # selesai. Bila berhenti karena batas waktu / batas pesanan / batch-get
    # gagal, sisanya masuk `unverified` (bukan berarti tidak ada).
    verified_not_found = list(unresolved) if search_complete else []
    unverified = [] if search_complete else list(unresolved)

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
            batch=kw_batch.get(_norm_text(row["keyword"]), ""),
        )
        for row in rows
    ]

    # Ringkasan per batch import Excel: berapa nomor batch itu yang ketemu.
    batch_summary: List[dict] = []
    if batch_groups:
        found_norms = {_norm_text(row["keyword"]) for row in rows}
        kw_text_by_norm = {_norm_text(kw): kw for kw in keywords}
        for group in batch_groups:
            keys = group["keys"]
            batch_summary.append({
                "name": group["name"],
                "number": group.get("number"),
                "total": len(keys),
                "found": sum(1 for key in keys if key in found_norms),
                "not_found": [
                    kw_text_by_norm.get(key, key) for key in keys if key not in found_norms
                ],
            })

    session_id = uuid.uuid4().hex[:12]
    _SESSIONS[session_id] = {
        "id": session_id,
        "created": _now(),
        "mode": mode,
        "orders": {o["orderId"]: o for o in matched_orders},
        "label_chunks": {},
        "output_dir": None,
        "batches": [],
        # Batch hasil import Excel (bila ada): dipakai "Proses & Buat Batch"
        # sebagai pengelompokan file PDF — bukan potong N resi per file.
        "import_batches": batch_groups,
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
        f"{len(verified_not_found):,} kata kunci tidak ditemukan"
        + (f", {len(unverified):,} belum terverifikasi." if unverified else "."),
        "ok" if matched_orders else "warn",
    )
    if verified_not_found:
        preview = ", ".join(verified_not_found[:20])
        _job_log(
            job,
            f"Tidak ditemukan: {preview}{' ...' if len(verified_not_found) > 20 else ''}",
            "warn",
        )
    if unverified:
        preview = ", ".join(unverified[:20])
        _job_log(
            job,
            f"Belum terverifikasi ({len(unverified):,} nomor): "
            f"{preview}{' ...' if len(unverified) > 20 else ''} — penyisiran berhenti "
            f"sebelum selesai (batas waktu {budget_seconds} dtk / batas pesanan), "
            f"jadi bukan berarti nomornya tidak ada. Persempit Tanggal Dari/Sampai, "
            f"naikkan Batas waktu, atau cari ulang.",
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
        "keywords_found": len(rows),
        "matched_count": len(matched_orders),
        "status_used": status_used,
        "status_fallback": status_fallback,
        "lookup_source": lookup_source,
        "index_age_seconds": index_age_seconds,
        "index_hits": len(index_rows),
        "results": results,
        "not_found": verified_not_found,
        "unverified": unverified,
        "budget_exceeded": budget_exceeded,
        "budget_seconds": budget_seconds,
        "search_complete": search_complete,
        "batch_summary": batch_summary,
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


def _shopee_route_split(
    orders: Dict[str, dict],
    order_ids: Iterable[str],
) -> Tuple[List[str], List[str]]:
    """Pisahkan order Shopee dari order channel lain.

    Dipakai "Ambil Label AWB" (dan `lookup-orders` dengan `auto_labels`):
    Open API Ginee menolak cetak label Shopee ("Printing does not support custom
    templates" — teruji 28-12-2026 untuk semua shop & ekspedisi Shopee),
    sedangkan sesi dashboard Ginee bisa. Jadi order ber-channel SHOPEE*
    dialihkan otomatis ke jalur dashboard, order lain tetap lewat Open API.

    Return: (order_non_shopee, order_shopee) — urutan dipertahankan.
    """
    api_ids: List[str] = []
    dash_ids: List[str] = []
    for oid in order_ids:
        key = str(oid)
        channel = str((orders.get(key) or {}).get("channel") or "").strip().upper()
        if channel.startswith("SHOPEE"):
            dash_ids.append(key)
        else:
            api_ids.append(key)
    return api_ids, dash_ids


def _label_error_hint(reasons: Iterable[str], channels: Iterable[str] = ()) -> str:
    """Saran perbaikan bila Ginee menolak cetak label (dibaca dari pesan Ginee).

    `channels` = channelId order yang ditolak (mis. SHOPEE_ID). Dipakai untuk
    membedakan dua kasus yang gejalanya sama ("custom template"):
      * Shopee — teruji 28-12-2026: SEMUA shop & ekspedisi Shopee ditolak walau
        Channel Template Label untuk Shopee sudah aktif, sementara TikTok dan
        Lazada normal. Jadi ini batasan Ginee untuk channel Shopee: cetak manual
        dari dashboard Ginee lalu upload PDF-nya lewat POST /manual-labels, bukan
        setelan app.
      * Channel lain — benar setelan template belum channel: tunjuk menu
        Ginee > Pengaturan Pesanan > Template Label.
    """
    text = " ".join(str(r or "") for r in reasons).lower()
    chans = {str(c or "").strip().upper() for c in channels if str(c or "").strip()}
    if "dashboard ginee" in text:
        # Jalur dashboard (erp.ginee.com) gagal: token kadaluarsa / file terlalu
        # besar. Petunjuk perbaikannya beda dari kasus template di bawah.
        return (
            "Cetak label lewat sesi dashboard Ginee gagal. Bila pesannya TOKEN_INVALID, login "
            "ulang ke erp.ginee.com -> F12 > tab Network -> klik request order-print -> klik "
            "kanan > Copy as cURL -> ambil bagian 'authorization: Bearer ...' -> perbarui "
            "GINEE_DASHBOARD_TOKEN di .env.ginee -> restart backend. Bila pesannya menyebut "
            "jumlah order terlalu banyak, kecilkan GINEE_DASHBOARD_CHUNK_SIZE (mis. 300). "
            "Sementara itu label bisa dicetak manual dari dashboard Ginee lalu diupload lewat "
            "'Upload PDF Label Manual'."
        )
    if "belum tergenerate" in text:
        # Ginee belum menyiapkan file label channel untuk order tsb (baru masuk /
        # baru pindah status) -> minta operator menyinkronkan ulang pesanan.
        return (
            "Ginee belum menyiapkan label channel untuk order yang ditolak ('Label pengiriman Channel "
            "belum tergenerate'). Klik 'Sinkronkan Pesanan' (atau sinkronkan ulang di dashboard Ginee) "
            "lalu ulangi 'Ambil Label AWB' — order channel lain yang sudah dapat label tidak terpengaruh."
        )
    looks_template = "custom template" in text or (
        "does not support" in text and "template" in text
    )
    if not looks_template:
        return ""
    if "SHOPEE_ID" in chans:
        return (
            "Ginee menolak cetak label Shopee lewat API: order Shopee masih diproses "
            "dengan template custom di sisi Ginee. Walau Channel Template Label untuk "
            "Shopee sudah aktif (Pengaturan Pesanan > Template Label), cetak via API "
            "teruji tetap menolak untuk semua shop & ekspedisi Shopee (SPX Hemat/Standard/"
            "Instant, SiCepat, Anteraja), sedangkan TikTok & Lazada normal. Solusinya: isi "
            "GINEE_DASHBOARD_TOKEN di .env.ginee supaya order Shopee otomatis dicetak lewat "
            "sesi dashboard Ginee (dipakai 'Ambil Label AWB' maupun tombol 'Cetak Label "
            "Shopee (Dashboard)'). Selama token belum diset: cetak manual label Shopee dari "
            "dashboard Ginee (bisa massal) -> simpan PDF -> klik 'Upload PDF Label Manual' di "
            "halaman ini. Halaman label dicocokkan otomatis lalu ikut digabung saat 'Proses & "
            "Buat Batch'."
        )
    return (
        "Template label shop tersebut masih 'Custom Template' di Ginee. Cetak lewat API "
        "hanya mendukung template channel: buka Ginee > Pengaturan Pesanan > Template "
        "Label (tombol 'Ubah'), aktifkan channel template untuk channel tersebut, lalu "
        "ulangi 'Ambil Label AWB'."
    )


async def _failed_shop_info(cfg: dict, order_ids: List[str]) -> dict:
    """Info channel + shop dari order yang ditolak saat cetak label.

    API cetak Ginee tidak menyebut channel/shop, jadi detail order ditarik lewat
    batch-get: `channelId` (SHOPEE_ID/TIKTOK_ID/...), `shopId` (id shop di
    Ginee), `externalShopId` (id shop di marketplace). Return:
    `{"note": "Order yang ditolak milik: SHOPEE_ID / shop Ginee SH… / ID shop 146….",
       "channels": ["SHOPEE_ID"]}`
    Gagal/kosong -> note kosong (tidak pernah menggagalkan job).
    """
    ids = [str(x) for x in order_ids if x]
    empty = {"note": "", "channels": []}
    if not ids or (cfg.get("api_style") or "").strip().lower() != "oms_v3":
        return empty
    chunk_size = max(1, min(int(cfg.get("batch_get_chunk") or 100), 100))
    shops: Dict[Tuple[str, str], str] = {}   # (channelId, shopId) -> externalShopId
    for i in range(0, len(ids), chunk_size):
        payload = build_oms_batch_get_payload(cfg, ids[i:i + chunk_size])
        try:
            status_code, parsed, _raw = await ginee_request(cfg, cfg["batch_get_path"], payload)
        except Exception:
            continue
        if not looks_like_success(status_code, parsed):
            continue
        data = parsed.get("data") if isinstance(parsed, dict) else None
        for item in data if isinstance(data, list) else []:
            if not isinstance(item, dict):
                continue
            chan = str(item.get("channelId") or "").strip().upper()
            sid = str(item.get("shopId") or "").strip()
            ext = str(item.get("externalShopId") or "").strip()
            if chan or sid or ext:
                shops.setdefault((chan, sid), ext)
        if len(ids) > chunk_size:
            await asyncio.sleep(0.25)   # QPS batch-get = 5
    if not shops:
        return empty
    channels = sorted({chan for (chan, _sid) in shops if chan})
    parts: List[str] = []
    for (chan, sid), ext in list(shops.items())[:4]:
        bits = []
        if chan:
            bits.append(chan)
        if sid:
            bits.append(f"shop Ginee {sid}")
        if ext:
            bits.append(f"ID shop marketplace {ext}")
        parts.append(" / ".join(bits))
    return {"note": "Order yang ditolak milik: " + "; ".join(parts) + ".", "channels": channels}


def _short_label_reason(detail: str) -> str:
    """Ringkas pesan error Ginee per order supaya enak dibaca di panel UI."""
    text = str(detail or "").strip()
    if " -> " in text:
        text = text.split(" -> ", 1)[1]
    parts = [p.strip() for p in text.split(" | ") if p.strip()]
    chosen = ""
    for part in parts:
        low = part.lower()
        if "parameter_error" in low or "custom template" in low:
            chosen = part
            break
    if not chosen:
        chosen = parts[0] if parts else text
    # Buang awalan "printFastAWB: HTTP 200: "
    chosen = re.sub(r"^[A-Za-z_]+:\s*HTTP\s+\d+:\s*", "", chosen).strip()
    if chosen.startswith("{"):
        chosen = "Ginee menolak cetak label (BUSINESS_ERROR tanpa pesan)"
    return chosen[:200]


async def _request_labels_doc(
    cfg: dict,
    order_ids: List[str],
    job: Optional[dict] = None,
) -> Tuple[List[str], str, List[str], Dict[str, str]]:
    """PrintOrder resmi (POST /openapi/order/v1/print) — satu orderId per request.

    Response sukses memuat `data.pdfUrl` (presigned URL OSS Ginee). Order yang
    gagal dilewati supaya order lain tetap dapat label; error pertama dipakai
    sebagai pesan bila tidak ada satu pun URL yang didapat.

    Return: (pdf_urls, sumber, order_ids_yang_dapat_label, {order_id: alasan_gagal})
    """
    path = cfg["print_awb_path"]
    urls: List[str] = []
    labeled: List[str] = []
    failed: Dict[str, str] = {}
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
            failed[order_id] = message
            continue
        if not looks_like_success(status_code, parsed):
            message = f"printOrder {order_id}: {describe_error(status_code, parsed, raw_text)}"
            if job is not None:
                _job_log(job, f"  {message}", "warn")
            first_error = first_error or message
            failed[order_id] = message
            continue
        found = collect_pdf_urls(parsed)
        if not found:
            message = f"printOrder {order_id}: response sukses tapi tanpa pdfUrl"
            if job is not None:
                _job_log(job, f"  {message}", "warn")
            first_error = first_error or message
            failed[order_id] = message
            continue
        urls.extend(u for u in found if u not in urls)
        labeled.append(order_id)
        await asyncio.sleep(0.02)

    if not urls:
        raise HTTPException(
            502,
            f"Gagal ambil label AWB. {first_error or 'tidak ada PDF yang dihasilkan Ginee'}",
        )
    return urls, "printOrder", labeled, failed


# ---------------------------------------------------------------------------
# Laju cetak label: QPS Ginee + berapa order dicetak PARALEL.
#   QPS daftar izin: PrintFastAWB 20, PrintAWB 5.
# Dulu tiap order dicetak BERURUTAN dengan jeda 0,25 dtk → 1.765 order ± 18
# menit (log live 29-12-2026: 50 order ≈ 46–48 dtk/chunk, 3/23 chunk di 83%).
# Padahal waktu itu habis untuk MENUNGGU balasan Ginee (±0,9 dtk/order), bukan
# di CPU: jadi beberapa order dicetak sekaligus (default 4, maks 8) dan QPS
# tetap dijaga `_RateGate` supaya tidak melanggar daftar izin.
# ---------------------------------------------------------------------------
PRINT_CONCURRENCY_DEFAULT = 4
PRINT_CONCURRENCY_MAX = 8
PRINT_FAST_QPS = 20
PRINT_AWB_QPS = 5


class _RateGate:
    """Pembatas laju (QPS) yang dipakai bersama banyak task asyncio."""

    def __init__(self, qps: float) -> None:
        self.interval = (1.0 / qps) if qps and qps > 0 else 0.0
        self._lock: Optional[asyncio.Lock] = None
        self._next = 0.0

    async def wait(self) -> None:
        if self.interval <= 0:
            return
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            now = asyncio.get_running_loop().time()
            delay = self._next - now
            self._next = max(now, self._next) + self.interval
        if delay > 0:
            await asyncio.sleep(delay)


_PRINT_FAST_GATE = _RateGate(PRINT_FAST_QPS)
_PRINT_AWB_GATE = _RateGate(PRINT_AWB_QPS)


def _print_concurrency(cfg: dict) -> int:
    try:
        value = int(cfg.get("print_concurrency") or PRINT_CONCURRENCY_DEFAULT)
    except (TypeError, ValueError):
        value = PRINT_CONCURRENCY_DEFAULT
    return max(1, min(value, PRINT_CONCURRENCY_MAX))


async def _request_labels_oms(
    cfg: dict,
    order_ids: List[str],
    job: Optional[dict] = None,
) -> Tuple[List[str], str, List[str], Dict[str, str]]:
    """Cetak label gaya OMS V3: PrintFastAWB V3 dulu, fallback PrintAWB V3.

    Keduanya hanya menerima SATU `orderId` per request:
      * fast-print : documentType wajib SHIPPING_LABEL, QPS 20 → dicoba lebih dulu
      * print      : documentType LABEL / PACKAGE, QPS 5
    Urutan ini hasil uji live 27-12-2026: `print` membalas BUSINESS_ERROR dengan
    message null untuk order yang justru sukses di `fast-print`, jadi fast-print
    didahulukan supaya tidak ada panggilan sia-sia.

    Order dicetak PARALEL (`print_concurrency`, default 4, maks 8) karena
    waktunya habis untuk menunggu balasan Ginee (±0,9 dtk/order). Laju panggilan
    tetap dibatasi `_RateGate` (PrintFastAWB 20 QPS, PrintAWB 5 QPS). Urutan
    hasil (`urls`, `labeled`) tetap mengikuti urutan `order_ids`. Order yang
    gagal dilewati supaya order lain tetap dapat label.
    """
    concurrency = _print_concurrency(cfg)
    sem = asyncio.Semaphore(concurrency)

    async def _print_one(order_id: str) -> dict:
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
        source_used = ""
        async with sem:
            for label, path, payload in attempts:
                gate = _PRINT_FAST_GATE if label == "printFastAWB" else _PRINT_AWB_GATE
                await gate.wait()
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
                    got.extend(found)
                    source_used = label
                    break
                errors.append(f"{label}: response sukses tapi tanpa pdfUrl")
        return {"order_id": order_id, "got": got, "source": source_used, "errors": errors}

    if concurrency > 1 and len(order_ids) > 1:
        results = list(await asyncio.gather(*[_print_one(oid) for oid in order_ids]))
    else:
        results = [await _print_one(oid) for oid in order_ids]

    urls: List[str] = []
    labeled: List[str] = []
    failed: Dict[str, str] = {}
    first_error = ""
    source = "printAWB(oms_v3)"
    for res in results:
        if res["got"]:
            urls.extend(u for u in res["got"] if u not in urls)
            labeled.append(res["order_id"])
            if res["source"]:
                source = f"{res['source']}(oms_v3)"
            continue
        detail = f"{res['order_id']} -> " + " | ".join(res["errors"] or ["tidak ada PDF"])
        first_error = first_error or detail
        failed[res["order_id"]] = detail
        if job is not None:
            _job_log(job, f"  {detail}", "warn")

    if not urls:
        info = await _failed_shop_info(cfg, list(failed.keys())) if failed else {"note": "", "channels": []}
        hint = _label_error_hint([first_error], info["channels"])
        if hint and info["note"]:
            hint = f"{hint} {info['note']}"
        raise HTTPException(
            502,
            f"Gagal ambil label AWB. {first_error or 'tidak ada PDF yang dihasilkan Ginee'}"
            + (f" {hint}" if hint else ""),
        )
    return urls, source, labeled, failed


async def _request_labels(
    cfg: dict,
    order_ids: List[str],
    job: Optional[dict] = None,
) -> Tuple[List[str], str, List[str], Dict[str, str]]:
    """Minta Ginee mencetak label untuk `order_ids`.

    Return: (pdf_urls, sumber, order_ids_yang_dapat_label, {order_id: alasan_gagal})
    """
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
                # Cetak massal: URL tidak bisa dipetakan per order di sini, jadi
                # semua order dianggap dapat label (dicocokkan nanti per halaman).
                return urls, label, list(order_ids), {}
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
    failed_all: Dict[str, str] = {}
    dash_ids: List[str] = []          # order Shopee yang dialihkan ke sesi dashboard
    dash_result: Optional[dict] = None
    api_error = ""                    # error Open API (bila satu chunk gagal total)

    if mode == "mock":
        for idx, ids in enumerate(chunks):
            key = f"{ids[0]}:{len(ids)}"
            chunk_store[key] = {
                "index": idx + 1, "order_ids": ids, "pdf_urls": [], "mock": True, "source": "mock",
                "labeled_ids": list(ids), "failed": {},
            }
            details.append({
                "index": idx + 1, "count": len(ids), "pdf_urls": 0, "labeled": len(ids),
                "failed": 0, "source": "mock",
            })
            _job_progress(job, 5 + ((idx + 1) / len(chunks)) * 90, f"Simulasi label {idx + 1}/{len(chunks)}")
            await asyncio.sleep(0)
        _job_log(job, f"Mode SIMULASI: {len(chunks)} chunk label siap diproses.", "ok")
    else:
        cfg = get_config()
        if not is_configured(cfg):
            raise HTTPException(400, "Kredensial Ginee belum diset — tidak bisa mencetak label.")
        # Open API Ginee menolak cetak label Shopee -> bila token sesi dashboard
        # sudah diset, order Shopee langsung dialihkan ke jalur dashboard supaya
        # pemanggil tidak perlu klik "Cetak Label Shopee (Dashboard)" terpisah.
        if is_dashboard_configured(cfg):
            api_ids, dash_ids = _shopee_route_split(session.get("orders") or {}, order_ids)
            if dash_ids:
                _job_log(
                    job,
                    f"{len(dash_ids):,} order Shopee dialihkan ke sesi dashboard Ginee "
                    f"(Open API Ginee menolak label Shopee)"
                    + (f"; {len(api_ids):,} order channel lain lewat Open API." if api_ids else "."),
                    "info",
                )
                chunks = [api_ids[i:i + chunk_size] for i in range(0, len(api_ids), chunk_size)]
        par = _print_concurrency(cfg)
        if par > 1:
            _job_log(
                job,
                f"Mencetak {par} order sekaligus (paralel; QPS dijaga PrintFastAWB {PRINT_FAST_QPS} / "
                f"PrintAWB {PRINT_AWB_QPS}). Ubah lewat GINEE_PRINT_CONCURRENCY bila perlu.",
                "info",
            )
        for idx, ids in enumerate(chunks):
            _job_progress(job, 5 + (idx / len(chunks)) * 90, f"Mencetak label {idx + 1}/{len(chunks)}")
            _job_log(job, f"Chunk {idx + 1}/{len(chunks)}: minta label {len(ids)} order ...")
            try:
                urls, source, labeled, failed = await _request_labels(cfg, ids, job)
            except HTTPException as exc:
                # Chunk gagal total (mis. semua order ditolak). Jangan hentikan job:
                # order Shopee yang dialihkan ke dashboard tetap harus dicetak.
                api_error = api_error or str(exc.detail)
                failed_all.update({oid: str(exc.detail) for oid in ids})
                _job_log(job, f"  Chunk {idx + 1} gagal total: {str(exc.detail)[:300]}", "warn")
                continue
            key = f"{ids[0]}:{len(ids)}"
            chunk_store[key] = {
                "index": idx + 1, "order_ids": ids, "pdf_urls": urls, "mock": False, "source": source,
                "labeled_ids": labeled, "failed": failed,
            }
            total_urls += len(urls)
            failed_all.update(failed)
            details.append({
                "index": idx + 1, "count": len(ids), "pdf_urls": len(urls),
                "labeled": len(labeled), "failed": len(failed), "source": source,
            })
            _job_log(job, f"  → {len(urls)} URL PDF diterima dari {source}.", "ok")
            if failed:
                first = next(iter(failed.values()))
                _job_log(job, f"  {len(failed)} order ditolak Ginee saat cetak label, mis. {first[:200]}", "warn")
            await asyncio.sleep(0.05)

    session["label_chunks"] = chunk_store

    # Order Shopee (dialihkan di atas) dicetak lewat sesi dashboard Ginee.
    # Chunk-nya (source="ginee-dashboard") masuk ke sesi yang sama sehingga
    # "Proses & Buat Batch" menggabungkan order Shopee + channel lain.
    dash_error = ""
    if dash_ids:
        try:
            dash_result = await _dashboard_labels_runner(
                job,
                DashboardLabelsRequest(
                    session_id=req.session_id, order_ids=dash_ids, mode=mode,
                ),
            )
        except HTTPException as exc:
            dash_error = str(exc.detail)
            _job_log(job, f"Cetak label Shopee lewat dashboard Ginee gagal: {dash_error[:300]}", "warn")
            failed_all.update({oid: dash_error for oid in dash_ids})
        else:
            total_urls += int(dash_result.get("total_pdf_urls") or 0)
            details.extend(dash_result.get("details") or [])
            for item in dash_result.get("failed_orders") or []:
                oid = str(item.get("orderId") or "")
                if oid:
                    failed_all.setdefault(oid, str(item.get("reason") or ""))

    # Tidak ada satu pun PDF (Open API maupun dashboard) -> job gagal dengan
    # pesan asli Ginee; bila sebagian dapat label, kegagalan sisanya dilaporkan
    # lewat failed_orders + hint.
    if mode != "mock" and not total_urls:
        detail = api_error or dash_error
        raise HTTPException(502, detail or "Gagal ambil label AWB. Tidak ada PDF yang dihasilkan Ginee.")

    if mode == "live":
        # Label yang sudah diminta dari Ginee -> tandai PRINTED di index lokal.
        # Hanya order yang BENAR-BENAR dapat label (bukan seluruh chunk).
        printed_ids = [
            str(oid)
            for chunk in chunk_store.values() if chunk.get("pdf_urls")
            for oid in (chunk.get("labeled_ids") or [])
        ]
        if printed_ids:
            try:
                _index_get().mark_printed(printed_ids)
            except Exception as exc:  # pragma: no cover - index hanya cache
                print(f"[GINEE BETA] Index lokal gagal ditandai PRINTED: {exc}")

    hint = _label_error_hint(failed_all.values()) if failed_all else ""
    if hint and mode == "live":
        # Sebutkan channel + shop yang ditolak; channel menentukan jenis sarannya.
        info = await _failed_shop_info(get_config(), list(failed_all.keys()))
        hint = _label_error_hint(failed_all.values(), info["channels"])
        if info["note"]:
            hint = f"{hint} {info['note']}"
    if hint:
        _job_log(job, hint, "warn")
    await _state_mark(job, req.session_id, "labeled")
    return {
        "session_id": req.session_id,
        "mode": mode,
        "chunks": len(chunks) + int((dash_result or {}).get("chunks") or 0),
        "chunk_size": chunk_size,
        "orders_covered": len(order_ids),
        "dashboard_orders": len(dash_ids),
        "total_pdf_urls": total_urls,
        "failed_count": len(failed_all),
        "failed_orders": [
            {"orderId": oid, "reason": _short_label_reason(reason)}
            for oid, reason in list(failed_all.items())[:200]
        ],
        "hint": hint,
        "details": details,
    }


# ---------------------------------------------------------------------------
# Job 2b: Cetak label lewat SESI DASHBOARD Ginee (erp.ginee.com)
#   Jalur untuk channel Shopee: Open API Ginee menolak cetak label Shopee
#   ("Printing does not support custom templates"), padahal dashboard Ginee
#   bisa. Backend memanggil endpoint internal dashboard
#     POST {dashboard}/saas/order-print/create
#          {"docType":"SHIPPING_LABEL","executeType":"SYNC","orderIds":[...]}
#   yang langsung membalas data.docContents = [URL PDF gabungan di CDN Ginee].
#   URL itu disimpan sebagai chunk `ginee-dashboard` lalu diproses seperti
#   label biasa (halaman dicocokkan ke pesanan saat "Proses & Buat Batch").
#   Hasil uji live 28-12-2026: 10 order Shopee -> 1 PDF 10 halaman (418 KB);
#   1.200 orderId sekali panggil sukses, 1.400 kena 504, 1.600+ gagal.
#   Chunk yang gagal otomatis dipecah dua lalu dicoba ulang (s.d. 25 order).
# ---------------------------------------------------------------------------
_DASHBOARD_MIN_SPLIT = 25


async def _dashboard_print_chunk(
    cfg: dict,
    ids: List[str],
    job: dict,
) -> Tuple[List[Tuple[List[str], List[str]]], Dict[str, str]]:
    """Cetak satu chunk lewat dashboard Ginee; gagal -> pecah dua lalu ulangi.

    Return: ([(order_ids, pdf_urls), ...], {order_id: alasan_gagal}).
    """
    urls, error = await dashboard_print_labels(cfg, ids)
    if urls:
        return [(ids, urls)], {}
    if len(ids) > _DASHBOARD_MIN_SPLIT:
        mid = len(ids) // 2
        _job_log(
            job,
            f"  Gagal minta {len(ids):,} order sekaligus ({error[:160]}) — dipecah jadi "
            f"{mid:,} + {len(ids) - mid:,} lalu dicoba lagi.",
            "warn",
        )
        done_a, fail_a = await _dashboard_print_chunk(cfg, ids[:mid], job)
        done_b, fail_b = await _dashboard_print_chunk(cfg, ids[mid:], job)
        merged = dict(fail_a)
        merged.update(fail_b)
        return done_a + done_b, merged
    _job_log(job, f"  {len(ids):,} order gagal dicetak lewat dashboard: {error[:200]}", "warn")
    return [], {oid: error for oid in ids}


async def _dashboard_labels_runner(job: dict, req: "DashboardLabelsRequest") -> dict:
    session = _require_session(req.session_id)
    mode = (req.mode or session.get("mode") or "live").strip().lower()

    order_ids: List[str] = []
    for raw in req.order_ids or []:
        oid = str(raw)
        if oid in session["orders"] and oid not in order_ids:
            order_ids.append(oid)
    if not order_ids:
        raise HTTPException(400, "Tidak ada pesanan terpilih yang valid di sesi ini.")

    cfg = get_config()
    if not is_dashboard_configured(cfg):
        raise HTTPException(
            400,
            "Token sesi dashboard Ginee belum diset. Login ke erp.ginee.com -> buka DevTools (F12) -> "
            "tab Network -> klik salah satu request (mis. order-print) -> klik kanan -> Copy -> "
            "Copy as cURL -> ambil bagian 'authorization: Bearer ...' -> simpan sebagai "
            "GINEE_DASHBOARD_TOKEN=<token> di file .env.ginee -> restart backend.",
        )

    chunk_size = int(req.chunk_size or cfg.get("dashboard_chunk_size") or 500)
    chunk_size = max(1, min(chunk_size, DASHBOARD_MAX_CHUNK_SIZE))
    chunks = [order_ids[i:i + chunk_size] for i in range(0, len(order_ids), chunk_size)]
    _job_log(
        job,
        f"Mencetak label {len(order_ids):,} pesanan lewat sesi dashboard Ginee dalam "
        f"{len(chunks)} chunk (maks {chunk_size:,} order/chunk).",
        "info",
    )

    chunk_store: Dict[str, dict] = dict(session.get("label_chunks") or {})
    details: List[dict] = []
    total_urls = 0
    failed_all: Dict[str, str] = {}
    index = len(chunk_store)

    for idx, ids in enumerate(chunks):
        _job_progress(
            job,
            5 + (idx / len(chunks)) * 90,
            f"Cetak label dashboard {idx + 1}/{len(chunks)}",
        )
        _job_log(job, f"Chunk {idx + 1}/{len(chunks)}: minta label {len(ids):,} order ...")
        done_parts, failed = await _dashboard_print_chunk(cfg, ids, job)
        for part_ids, urls in done_parts:
            index += 1
            chunk_store[f"{part_ids[0]}:{len(part_ids)}:dash"] = {
                "index": index,
                "order_ids": part_ids,
                "pdf_urls": urls,
                "mock": False,
                "source": "ginee-dashboard",
                "labeled_ids": list(part_ids),
                "failed": {},
            }
            total_urls += len(urls)
            details.append({
                "index": index,
                "count": len(part_ids),
                "pdf_urls": len(urls),
                "labeled": len(part_ids),
                "failed": 0,
                "source": "ginee-dashboard",
            })
            _job_log(job, f"  → {len(urls)} URL PDF diterima (label {len(part_ids):,} order).", "ok")
        failed_all.update(failed)
        await asyncio.sleep(0.05)

    session["label_chunks"] = chunk_store

    if not total_urls:
        first = next(iter(failed_all.values()), "")
        raise HTTPException(
            502,
            "Gagal cetak label lewat dashboard Ginee. "
            + (first[:300] or "Tidak ada PDF yang dihasilkan."),
        )

    if mode == "live":
        printed_ids = [
            str(oid)
            for chunk in chunk_store.values()
            if chunk.get("source") == "ginee-dashboard"
            for oid in (chunk.get("labeled_ids") or [])
        ]
        if printed_ids:
            try:
                _index_get().mark_printed(printed_ids)
            except Exception as exc:  # pragma: no cover - index hanya cache
                print(f"[GINEE BETA] Index lokal gagal ditandai PRINTED: {exc}")

    await _state_mark(job, req.session_id, "labeled")
    return {
        "session_id": req.session_id,
        "mode": mode,
        "chunks": len(details),
        "chunk_size": chunk_size,
        "orders_covered": sum(int(d["count"]) for d in details),
        "total_pdf_urls": total_urls,
        "failed_count": len(failed_all),
        "failed_orders": [
            {"orderId": oid, "reason": str(reason)[:200]}
            for oid, reason in list(failed_all.items())[:200]
        ],
        "hint": "",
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
    # Alasan per order saat Ginee menolak cetak label (dari langkah "Ambil Label AWB").
    reason_by_order: Dict[str, str] = {}
    for chunk in chunks:
        for oid, reason in (chunk.get("failed") or {}).items():
            reason_by_order.setdefault(str(oid), str(reason))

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
            urls = list(chunk.get("pdf_urls") or [])
            if urls:
                # Unduh paralel (satu koneksi keep-alive) — urutan halaman tetap
                # mengikuti urutan URL, jadi pencocokan halaman tidak berubah.
                got_pdfs, dl_errors = await _download_pdfs(urls)
                pdfs.extend(got_pdfs)
                for err in dl_errors:
                    if err not in warnings:
                        warnings.append(err)
                    _job_log(job, f"  Gagal unduh PDF: {err}", "warn")

        for pdf_bytes in pdfs:
            pages, unmatched, notes = await asyncio.to_thread(_match_label_pages, chunk_orders, pdf_bytes)
            unmatched_pages += unmatched
            for note in notes:
                if note not in warnings:
                    warnings.append(note)
            for oid, page_list in pages.items():
                if oid in selected_ids:
                    pages_by_order.setdefault(oid, []).extend(page_list)

        # Halaman dari upload PDF manual (label yang dicetak dari dashboard Ginee)
        local_pages = chunk.get("local_pages") or {}
        got_local = 0
        for oid, b64_pages in local_pages.items():
            if oid not in selected_ids:
                continue
            for b64 in b64_pages or []:
                try:
                    pages_by_order.setdefault(oid, []).append(base64.b64decode(b64))
                    got_local += 1
                except Exception:
                    continue
        if got_local:
            _job_log(job, f"  {got_local} halaman label dari upload manual (dashboard Ginee).")
        await asyncio.sleep(0)

    if not pages_by_order:
        raise HTTPException(400, "Tidak ada halaman label yang berhasil dicocokkan dengan pesanan.")

    import_batches = list(session.get("import_batches") or [])
    out_dir = os.path.join(_output_root(), f"{req.session_id}_{uuid.uuid4().hex[:6]}")
    batch_mode = "size"
    if import_batches:
        # Batch dari import Excel: file PDF mengikuti kelompok sheet Excel
        # (mis. "Batch 1 (50 Resi - 72 SKU)"), jadi "Resi per File Batch" tidak
        # berlaku — jumlah resi per batch bebas sesuai isi Excel.
        groups = _group_orders_for_import_batches(selected, import_batches)
        batch_mode = "excel"
        _job_log(
            job,
            f"Membagi {len(selected):,} resi sesuai {len(import_batches):,} batch hasil import "
            f"Excel (tanpa potong {batch_size} resi per file) ...",
            "info",
        )
        write_result = await asyncio.to_thread(
            _write_import_batches, groups, pages_by_order, selected, out_dir, job
        )
    else:
        sorted_orders = sorted(selected, key=_rak_sort_key)
        _job_log(job, f"Mengurutkan {len(sorted_orders):,} resi berdasarkan Zona/Nomor Rak, "
                      f"lalu memotong {batch_size} resi per file ...", "info")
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
    missing_reasons = [reason_by_order.get(o["orderId"], "") for o in missing]
    missing_hint = _label_error_hint(missing_reasons)
    if missing_hint and mode == "live":
        cfg_missing = get_config()
        if is_configured(cfg_missing):
            info = await _failed_shop_info(cfg_missing, [o["orderId"] for o in missing])
            missing_hint = _label_error_hint(missing_reasons, info["channels"])
            if info["note"]:
                missing_hint = f"{missing_hint} {info['note']}"
    if missing_hint:
        _job_log(job, missing_hint, "warn")
    total_pages = sum(int(b["pages"]) for b in batches)
    _job_log(job, f"{len(batches)} file batch dibuat ({total_pages:,} halaman).", "ok")

    await _state_save_batches(job, session)

    return {
        "session_id": req.session_id,
        "mode": mode,
        "batch_size": batch_size,
        "batch_mode": batch_mode,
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
                "reason": _short_label_reason(reason_by_order.get(o["orderId"], "")),
            }
            for o in missing[:200]
        ],
        "missing_label_hint": missing_hint,
        "unmatched_pages": unmatched_pages,
        "warnings": warnings[:50],
        "batches": batches,
        "zip_url": zip_url,
        "zip_name": f"Ginee_Resi_{len(batches)}_Batch.zip",
    }


# ---------------------------------------------------------------------------
# Jalur cadangan: upload PDF label yang dicetak MANUAL dari dashboard Ginee
#   Dipakai saat Ginee menolak cetak lewat API (mis. semua order SHOPEE_ID:
#   "Printing does not support custom templates"). Operator cetak label Shopee
#   dari dashboard Ginee -> simpan PDF -> upload di sini; tiap halaman dicocokkan
#   ke pesanan sesi lewat teks halaman (No. Resi / No. Pesanan) lalu ikut
#   digabung saat 'Proses & Buat Batch' — tanpa memanggil API cetak Ginee.
# ---------------------------------------------------------------------------
def _parse_id_list(value: str) -> List[str]:
    """Terima JSON array (`["SO.."]`) atau daftar dipisah baris/koma."""
    text = str(value or "").strip()
    if not text:
        return []
    try:
        parsed = json.loads(text)
    except Exception:
        parsed = None
    if isinstance(parsed, list):
        raw_ids = [str(x).strip() for x in parsed]
    elif isinstance(parsed, str):
        raw_ids = [parsed.strip()]
    else:
        raw_ids = [p.strip().strip('"').strip("'") for p in re.split(r"[\s,;]+", text)]
    out: List[str] = []
    for oid in raw_ids:
        if oid and oid not in out:
            out.append(oid)
    return out


@router.post("/manual-labels")
async def ginee_beta_manual_labels(
    session_id: str = Form(...),
    file: UploadFile = File(...),
    order_ids: str = Form(""),
    mode: str = Form(""),
) -> dict:
    """Simpan halaman label dari PDF yang dicetak manual (dashboard Ginee).

    `order_ids` (opsional, JSON array / dipisah koma) membatasi kandidat
    pencocokan; kosong = semua pesanan sesi. Halaman yang cocok disimpan di
    chunk `upload-manual` pada sesi (in-memory) dan dipakai oleh
    `POST /process-batches`.
    """
    _prune_state()
    session = _require_session(session_id)
    pdf_bytes = await file.read()
    if not pdf_bytes:
        raise HTTPException(400, "File PDF kosong.")
    if not pdf_bytes[:5].startswith(b"%PDF"):
        raise HTTPException(400, "File bukan PDF. Ekspor label dari dashboard Ginee dalam format PDF.")

    wanted = _parse_id_list(order_ids)
    candidates = [session["orders"][oid] for oid in wanted if oid in session["orders"]]
    if not candidates:
        candidates = list(session["orders"].values())
    if not candidates:
        raise HTTPException(400, "Sesi ini belum berisi pesanan. Jalankan 'Sinkronkan Pesanan' dulu.")

    pages_by_order, unmatched, notes = await asyncio.to_thread(
        _match_label_pages, candidates, pdf_bytes
    )
    if not pages_by_order:
        raise HTTPException(
            400,
            "Tidak ada halaman PDF yang cocok dengan pesanan di sesi ini. Pastikan PDF berisi label "
            "pesanan yang sama (No. Resi / No. Pesanan terbaca di halaman). " + " ".join(notes),
        )

    chunk_store: Dict[str, dict] = dict(session.get("label_chunks") or {})
    matched_ids = list(pages_by_order.keys())
    filename = os.path.basename(file.filename or "label-manual.pdf")
    chunk_store[f"manual:{uuid.uuid4().hex[:8]}"] = {
        "index": len(chunk_store) + 1,
        "order_ids": matched_ids,
        "pdf_urls": [],
        "mock": False,
        "source": "upload-manual",
        "labeled_ids": matched_ids,
        "failed": {},
        "filename": filename,
        "local_pages": {
            oid: [base64.b64encode(p).decode("ascii") for p in plist]
            for oid, plist in pages_by_order.items()
        },
    }
    session["label_chunks"] = chunk_store

    if (mode or session.get("mode") or "live").strip().lower() == "live":
        try:
            _index_get().mark_printed(matched_ids)
        except Exception as exc:  # pragma: no cover - index hanya cache
            print(f"[GINEE BETA] Index lokal gagal ditandai PRINTED: {exc}")

    orders_out = []
    for oid in matched_ids[:200]:
        order = session["orders"].get(oid) or {}
        orders_out.append({
            "orderId": oid,
            "orderSn": order.get("orderSn") or "",
            "trackingNumber": order.get("trackingNumber") or "",
            "pages": len(pages_by_order.get(oid) or []),
        })
    return {
        "session_id": session_id,
        "filename": filename,
        "matched_orders": len(matched_ids),
        "pages_matched": sum(len(v) for v in pages_by_order.values()),
        "unmatched_pages": unmatched,
        "warnings": notes,
        "orders": orders_out,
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


class DashboardLabelsRequest(BaseModel):
    """Cetak label lewat sesi dashboard Ginee (erp.ginee.com) — jalur Shopee."""
    session_id: str
    order_ids: Optional[List[str]] = None
    mode: Optional[str] = None
    chunk_size: Optional[int] = None   # default GINEE_DASHBOARD_CHUNK_SIZE (500)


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


class LookupBatchGroup(BaseModel):
    """Satu batch dari import Excel: nama sheet + daftar nomor di kolom A."""
    name: str = ""
    number: Optional[int] = None           # angka pada nama sheet, mis. "Batch 3 (...)"
    keywords: Optional[List[str]] = None   # isi kolom A mulai baris 2


class LookupOrdersRequest(BaseModel):
    """Daftar No. Pesanan marketplace / No. Resi (AWB) / Order ID Ginee."""
    keywords: Optional[List[str]] = None   # satu nomor per elemen
    raw_text: Optional[str] = None         # alternatif: tempelan bebas (baris/koma/spasi)
    # Batch hasil import Excel (opsional). Nomornya ikut dicari dan dipakai
    # sebagai pengelompokan file PDF di "Proses & Buat Batch" (tanpa potong N).
    batches: Optional[List[LookupBatchGroup]] = None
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
    # True = cari kandidat di index lokal dulu (instan) lalu verifikasi live
    # ke Ginee; kata kunci yang tidak ada di index tetap disisir langsung.
    use_index: bool = True
    # Batas waktu pencarian live (detik). 0 = tanpa batas (perilaku lama).
    # Bila habis sebelum sisiran selesai, sisa nomor dilaporkan `unverified`.
    time_budget_seconds: int = LOOKUP_TIME_BUDGET_DEFAULT
    auto_labels: bool = False              # True = langsung cetak label + batch PDF
    batch_size: int = 50
    chunk_size: Optional[int] = None


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@router.get("/status")
async def ginee_beta_status() -> dict:
    _ensure_index_worker()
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
        "print_concurrency": _print_concurrency(cfg),
        # Sesi dashboard Ginee (erp.ginee.com) untuk cetak label Shopee.
        "dashboard": {
            "configured": is_dashboard_configured(cfg),
            "base_url": cfg["dashboard_base_url"],
            "print_path": cfg["dashboard_print_path"],
            "token_set": bool(cfg["dashboard_token"]),
            "token_preview": mask_secret(cfg["dashboard_token"]) if cfg["dashboard_token"] else "",
            "chunk_size": cfg["dashboard_chunk_size"],
            "env": "GINEE_DASHBOARD_TOKEN (.env.ginee)",
        },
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
    _ensure_index_worker()
    job = _start_job("sync-orders", None, lambda j: _sync_orders_runner(j, req))
    return {"job_id": job["id"], "kind": job["kind"]}


@router.post("/lookup-orders")
async def ginee_beta_lookup_orders(req: LookupOrdersRequest) -> dict:
    """Cari pesanan dari daftar No. Pesanan / No. Resi, opsional langsung cetak label.

    Mendukung satu nomor maupun massal (mis. 50 No. Pesanan sekaligus). Hasilnya
    memuat status pesanan + status cetak label (PRINTED / NOT_PRINTED) per nomor,
    dan membuat sesi baru sehingga bisa dilanjutkan ke Ambil Label AWB / Proses
    Batch seperti alur Sinkronkan Pesanan.

    Dengan `use_index=True` (default) pencarian mulai dari index pesanan aktif
    (`GET /index/status`) sehingga biasanya selesai ± 1 detik; kandidat tetap
    diverifikasi live ke Ginee dan sisanya disisir seperti biasa.
    """
    _prune_state()
    _ensure_index_worker()
    job = _start_job("lookup-orders", None, lambda j: _lookup_orders_runner(j, req))
    return {"job_id": job["id"], "kind": job["kind"]}


@router.get("/index/status")
async def ginee_beta_index_status() -> dict:
    """Ringkasan index pesanan aktif + status worker (dipakai bar status UI)."""
    _ensure_index_worker()
    return _index_status_payload()


@router.post("/index/refresh")
async def ginee_beta_index_refresh() -> dict:
    """Minta worker latar menyegarkan index sekarang (tanpa menunggu jadwal)."""
    _ensure_index_worker()
    if not _index_enabled():
        raise HTTPException(400, "Index pesanan dimatikan (GINEE_INDEX_ENABLED=0).")
    if not is_configured(get_config()):
        raise HTTPException(400, "Kredensial Ginee belum diset — index tidak bisa disegarkan.")
    _INDEX_STATE["wake"] = True
    _INDEX_STATE["next_run"] = _now()
    return {"ok": True, "queued": True, "message": "Index pesanan akan disegarkan di latar belakang."}


@router.post("/index/reset")
async def ginee_beta_index_reset() -> dict:
    """Kosongkan index (cache) — worker akan mengisinya lagi dari awal."""
    _ensure_index_worker()
    try:
        _index_get().reset()
    except Exception as exc:
        raise HTTPException(500, f"Gagal mengosongkan index: {exc}")
    _INDEX_STATE.update({"last_run": None, "last_error": "", "next_run": _now()})
    return {"ok": True, "message": "Index dikosongkan; worker akan mengisi ulang."}


@router.post("/fetch-labels")
async def ginee_beta_fetch_labels(req: FetchLabelsRequest) -> dict:
    _prune_state()
    _require_session(req.session_id)
    job = _start_job("fetch-labels", req.session_id, lambda j: _fetch_labels_runner(j, req))
    return {"job_id": job["id"], "session_id": req.session_id, "kind": job["kind"]}


@router.post("/dashboard-labels")
async def ginee_beta_dashboard_labels(req: DashboardLabelsRequest) -> dict:
    """Cetak label lewat sesi dashboard Ginee (jalur Shopee, tanpa batas 100)."""
    _prune_state()
    _require_session(req.session_id)
    job = _start_job("dashboard-labels", req.session_id, lambda j: _dashboard_labels_runner(j, req))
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


# ---------------------------------------------------------------------------
# Worker index pesanan aktif dimulai malas dari endpoint (/status, lookup,
# sync, /index/*). Percobaan di bawah hanya berhasil bila modul ini diimpor
# di dalam event loop yang sedang berjalan (mis. saat uvicorn --reload).
# ---------------------------------------------------------------------------
try:
    _ensure_index_worker()
except Exception:  # pragma: no cover - defensif
    pass

