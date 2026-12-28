"""
Index lokal pesanan aktif (SQLite) untuk Ginee API Sync (Beta).

Kenapa ada: POST /openapi/v3/oms/order/list tidak punya filter cari (No.
Pesanan / No. Resi diabaikan Ginee), jadi "mencari" = menyisir daftar 100
per halaman dengan laju ± 1 detik/halaman. Satu hari sibuk status ALL bisa
6.400 pesanan (65 halaman ≈ 65–80 detik), sedangkan READY_TO_SHIP hanya
100–350 pesanan (2–4 halaman ≈ 2–4 detik).

Modul ini menyimpan index ringan pesanan aktif ke SQLite lokal:

  * index_orders : satu baris per orderId + status terakhir yang diketahui
  * index_keys   : kunci pencarian ternormalisasi (No. Pesanan, Order ID,
                   No. Resi, No. paket) -> order_id
  * index_meta   : watermark incremental per status

Index hanya untuk MENEMUKAN kandidat (milidetik). Status & detail pesanan
tetap diverifikasi live ke Ginee (batch-get) sebelum dipakai, dan kunci yang
tidak ada di index tetap disisir langsung seperti biasa — jadi index tidak
pernah membuat hasil "tidak ditemukan" palsu.

Semantik `missing_since`:
  * NULL   -> masih ada di sisiran penuh terakhir status tersebut (aktif)
  * terisi -> sudah tidak muncul lagi di daftar statusnya (mis. pindah ke
              SHIPPING) atau terverifikasi berstatus non-aktif. Barisnya TIDAK
              dihitung sebagai "aktif" dan dihapus setelah `retention_days`,
              tetapi masih bisa dipakai untuk mencari.

Lokasi file: <root project>/data/ginee_index.sqlite (ubah lewat env
GINEE_INDEX_PATH). File ini cache — boleh dihapus kapan saja.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Tuple

_ALNUM_RE = re.compile(r"[^A-Z0-9]")

# Status yang masih dipantau index (masih bisa berubah / masih dicari operator).
ACTIVE_STATUSES = ("READY_TO_SHIP", "PAID", "PENDING_PAYMENT")

# Sama dengan _LOOKUP_KEY_FIELDS di ginee_api_beta.py (urutan = prioritas).
_KEY_FIELDS = (
    ("orderSn", "orderSn"),               # No. Pesanan marketplace
    ("externalOrderSn", "orderSn"),
    ("orderId", "orderId"),               # Order ID Ginee (SO...)
    ("trackingNumber", "tracking"),       # No. Resi / AWB
    ("packageId", "package"),             # No. paket Ginee (OFG...)
)

# Jumlah kata kunci per query IN (...) — jauh di bawah batas variabel SQLite.
_KEY_CHUNK = 400

_SCHEMA = """
CREATE TABLE IF NOT EXISTS index_orders (
    order_id TEXT PRIMARY KEY,
    order_sn TEXT NOT NULL DEFAULT '',
    external_order_sn TEXT NOT NULL DEFAULT '',
    package_id TEXT NOT NULL DEFAULT '',
    tracking_number TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    courier TEXT NOT NULL DEFAULT '',
    shop_name TEXT NOT NULL DEFAULT '',
    label_print_status TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER NOT NULL DEFAULT 0,
    first_seen REAL NOT NULL DEFAULT 0,
    last_seen REAL NOT NULL DEFAULT 0,
    last_scan REAL NOT NULL DEFAULT 0,
    missing_since REAL,
    payload TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS index_keys (
    k TEXT NOT NULL,
    order_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (k, order_id)
);
CREATE INDEX IF NOT EXISTS idx_index_keys_order ON index_keys(order_id);
CREATE TABLE IF NOT EXISTS index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);
"""

_UPSERT_SQL = """
INSERT INTO index_orders (
    order_id, order_sn, external_order_sn, package_id,
    tracking_number, status, courier, shop_name,
    label_print_status, created_at_ms, first_seen,
    last_seen, last_scan, missing_since, payload
) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(order_id) DO UPDATE SET
    order_sn = excluded.order_sn,
    external_order_sn = excluded.external_order_sn,
    package_id = excluded.package_id,
    tracking_number = excluded.tracking_number,
    status = excluded.status,
    courier = excluded.courier,
    shop_name = excluded.shop_name,
    label_print_status = CASE
        WHEN excluded.label_print_status <> '' THEN excluded.label_print_status
        ELSE index_orders.label_print_status END,
    created_at_ms = CASE
        WHEN excluded.created_at_ms > 0 THEN excluded.created_at_ms
        ELSE index_orders.created_at_ms END,
    last_seen = excluded.last_seen,
    last_scan = MAX(index_orders.last_scan, excluded.last_scan),
    missing_since = CASE
        WHEN excluded.missing_since IS NULL THEN NULL
        ELSE COALESCE(index_orders.missing_since, excluded.missing_since) END,
    payload = excluded.payload
"""


def norm_text(value: Any) -> str:
    """Normalisasi kunci pencarian (sama dengan _norm_text di ginee_api_beta)."""
    return _ALNUM_RE.sub("", str(value or "").upper())


def default_index_path(project_root: str) -> str:
    """Lokasi file index; bisa dioverride lewat env GINEE_INDEX_PATH."""
    env = (os.getenv("GINEE_INDEX_PATH") or "").strip()
    if env:
        return env
    return os.path.join(project_root, "data", "ginee_index.sqlite")


def order_keys(order: dict) -> List[Tuple[str, str]]:
    """Kunci (ternormalisasi) milik satu order -> [(kunci, jenis_cocok), ...]."""
    keys: List[Tuple[str, str]] = []
    seen: set = set()
    for field, kind in _KEY_FIELDS:
        norm = norm_text(order.get(field))
        if len(norm) < 6 or norm in seen:
            continue
        seen.add(norm)
        keys.append((norm, kind))
    return keys


def extract_created_ms(raw: Any) -> int:
    """Ambil waktu createAt (epoch ms) dari order mentah Ginee; 0 bila tak ada."""
    if not isinstance(raw, dict):
        return 0
    for key in ("createdAt", "createdAtMs", "createTime", "createdTime",
                "orderCreateTime", "createAt", "gmtCreate"):
        value = raw.get(key)
        if value is None or value == "":
            continue
        if isinstance(value, (int, float)):
            number = int(value)
            return number if number > 10 ** 11 else number * 1000
        text = str(value).strip()
        if text.isdigit():
            number = int(text)
            return number if number > 10 ** 11 else number * 1000
        try:
            stamp = text.replace("Z", "+00:00").replace(" ", "T")
            parsed = datetime.fromisoformat(stamp[:32])
            return int(parsed.timestamp() * 1000)
        except (ValueError, TypeError):
            continue
    return 0


class OrderIndex:
    """Akses SQLite sederhana: 1 koneksi, dikunci `threading.Lock`."""

    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()
        self._conn: Optional[sqlite3.Connection] = None

    # ------------------------------------------------------------------
    # Koneksi
    # ------------------------------------------------------------------
    def _connect(self) -> sqlite3.Connection:
        if self._conn is not None:
            return self._conn
        folder = os.path.dirname(os.path.abspath(self.path))
        if folder and not os.path.isdir(folder):
            os.makedirs(folder, exist_ok=True)
        conn = sqlite3.connect(self.path, timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.Error:
            pass
        conn.executescript(_SCHEMA)
        conn.commit()
        self._conn = conn
        return conn

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                try:
                    self._conn.close()
                finally:
                    self._conn = None

    # ------------------------------------------------------------------
    # Tulis
    # ------------------------------------------------------------------
    def upsert(
        self,
        orders: Iterable[dict],
        *,
        scanned_status: Optional[str] = None,
        created_ms: Optional[Dict[str, int]] = None,
        now: Optional[float] = None,
        scan_started: Optional[float] = None,
    ) -> int:
        """Masukkan / perbarui pesanan.

        `scanned_status` diisi bila baris berasal dari sisiran sebuah status
        (berarti pesanan MASIH ada di daftar itu -> `missing_since` dibersihkan
        dan `last_scan` dimajukan). `scanned_status=None` dipakai untuk hasil
        verifikasi live / pembelajaran dari job lain: status disimpan apa
        adanya, dan status non-aktif (mis. SHIPPING) ditandai `missing_since`.
        """
        ts = float(now if now is not None else time.time())
        scan_ts = float(scan_started) if scan_started else (ts if scanned_status else 0.0)
        count = 0
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                for order in orders:
                    if not isinstance(order, dict):
                        continue
                    oid = str(order.get("orderId") or "").strip()
                    if not oid:
                        continue
                    status = str(order.get("status") or scanned_status or "").strip().upper()
                    missing_value: Optional[float] = None
                    if scanned_status is None and status not in ACTIVE_STATUSES:
                        missing_value = ts
                    created = 0
                    if created_ms and oid in created_ms:
                        created = int(created_ms.get(oid) or 0)
                    cur.execute(_UPSERT_SQL, (
                        oid,
                        str(order.get("orderSn") or ""),
                        str(order.get("externalOrderSn") or ""),
                        str(order.get("packageId") or ""),
                        str(order.get("trackingNumber") or ""),
                        status,
                        str(order.get("courier") or ""),
                        str(order.get("shopName") or ""),
                        str(order.get("labelPrintStatus") or ""),
                        created,
                        ts,
                        ts,
                        scan_ts,
                        missing_value,
                        json.dumps(order, ensure_ascii=False, default=str),
                    ))
                    cur.execute("DELETE FROM index_keys WHERE order_id = ?", (oid,))
                    keys = order_keys(order)
                    if keys:
                        cur.executemany(
                            "INSERT OR REPLACE INTO index_keys (k, order_id, kind) VALUES (?,?,?)",
                            [(key, oid, kind) for key, kind in keys],
                        )
                    count += 1
                conn.commit()
            except sqlite3.Error:
                conn.rollback()
                raise
        return count

    def mark_missing(self, status: str, scan_started: float) -> int:
        """Tandai baris yang TIDAK muncul di sisiran penuh sebuah status.

        Hanya dipanggil setelah sisiran penuh berhasil dan tidak terpotong batas
        `cap`. Baris berstatus S yang `last_scan`-nya lebih lama dari awal
        sisiran berarti tidak ada lagi di daftar status itu: sudah pindah status
        (mis. ke SHIPPING) atau sudah kedaluwarsa jendela pantau. Baris seperti
        itu keluar dari hitungan "aktif" (dan dihapus setelah masa retensi),
        tetapi masih bisa dipakai untuk mencari.
        """
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    """
                    UPDATE index_orders SET missing_since = ?
                    WHERE missing_since IS NULL
                      AND UPPER(status) = ?
                      AND last_scan < ?
                    """,
                    (float(scan_started), str(status or "").upper(), float(scan_started)),
                )
                conn.commit()
                return int(cur.rowcount or 0)
            except sqlite3.Error:
                conn.rollback()
                raise

    def prune(self, retention_days: float, now: Optional[float] = None) -> int:
        """Hapus baris `missing_since` yang lebih tua dari masa retensi."""
        cutoff = float(now if now is not None else time.time()) - float(retention_days) * 86400
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute(
                    "DELETE FROM index_orders WHERE missing_since IS NOT NULL AND missing_since < ?",
                    (cutoff,),
                )
                conn.execute(
                    "DELETE FROM index_keys WHERE order_id NOT IN (SELECT order_id FROM index_orders)"
                )
                conn.commit()
                try:
                    # Jaga file WAL tetap kecil (dipanggil sekali per putaran worker).
                    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                except sqlite3.Error:
                    pass
                return int(cur.rowcount or 0)
            except sqlite3.Error:
                conn.rollback()
                raise

    def mark_printed(self, order_ids: Iterable[str]) -> int:
        """Tandai label sudah dicetak (dari job Ambil Label AWB)."""
        ids = [str(oid) for oid in order_ids if str(oid or "").strip()]
        if not ids:
            return 0
        ts = time.time()
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.executemany(
                    "UPDATE index_orders SET label_print_status = 'PRINTED', last_seen = ? "
                    "WHERE order_id = ?",
                    [(ts, oid) for oid in ids],
                )
                conn.commit()
                return int(cur.rowcount or 0)
            except sqlite3.Error:
                conn.rollback()
                raise

    def reset(self) -> None:
        """Kosongkan seluruh isi index (skema tetap)."""
        with self._lock:
            conn = self._connect()
            conn.execute("DELETE FROM index_keys")
            conn.execute("DELETE FROM index_orders")
            conn.execute("DELETE FROM index_meta")
            conn.commit()

    # ------------------------------------------------------------------
    # Watermark
    # ------------------------------------------------------------------
    def get_watermark(self, status: str) -> float:
        with self._lock:
            row = self._connect().execute(
                "SELECT value FROM index_meta WHERE key = ?",
                (f"watermark:{str(status or '').upper()}",),
            ).fetchone()
        try:
            return float(row["value"]) if row else 0.0
        except (TypeError, ValueError):
            return 0.0

    def set_watermark(self, status: str, value: float) -> None:
        with self._lock:
            conn = self._connect()
            conn.execute(
                "INSERT INTO index_meta (key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (f"watermark:{str(status or '').upper()}", repr(float(value))),
            )
            conn.commit()

    # ------------------------------------------------------------------
    # Baca
    # ------------------------------------------------------------------
    def lookup(self, keywords: Iterable[str]) -> List[Tuple[str, str, str]]:
        """Cari kata kunci di index. Return [(keyword, order_id, kind), ...]."""
        pairs = [(str(kw), norm_text(kw)) for kw in keywords]
        pairs = [(kw, norm) for kw, norm in pairs if norm]
        if not pairs:
            return []
        wanted = sorted({norm for _kw, norm in pairs})
        found: Dict[str, Tuple[str, str]] = {}
        with self._lock:
            conn = self._connect()
            for start in range(0, len(wanted), _KEY_CHUNK):
                chunk = wanted[start:start + _KEY_CHUNK]
                placeholders = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT k, order_id, kind FROM index_keys WHERE k IN ({placeholders}) "
                    "ORDER BY rowid",
                    chunk,
                ).fetchall()
                for row in rows:
                    found.setdefault(
                        str(row["k"]), (str(row["order_id"]), str(row["kind"] or ""))
                    )
        out: List[Tuple[str, str, str]] = []
        for keyword, norm in pairs:
            hit = found.get(norm)
            if hit:
                out.append((keyword, hit[0], hit[1]))
        return out

    def tracking_map(self, order_ids: Iterable[str]) -> Dict[str, str]:
        """{order_id: tracking_number} untuk baris yang sudah ada di index.

        Dipakai worker untuk memutuskan baris mana yang perlu batch-get:
        baris baru (belum ada di index) atau yang belum punya No. Resi.
        """
        ids = [str(oid) for oid in order_ids if str(oid or "").strip()]
        out: Dict[str, str] = {}
        if not ids:
            return out
        with self._lock:
            conn = self._connect()
            for start in range(0, len(ids), _KEY_CHUNK):
                chunk = ids[start:start + _KEY_CHUNK]
                placeholders = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT order_id, tracking_number FROM index_orders "
                    f"WHERE order_id IN ({placeholders})",
                    chunk,
                ).fetchall()
                for row in rows:
                    out[str(row["order_id"])] = str(row["tracking_number"] or "")
        return out

    def stats(self) -> dict:
        """Ringkasan isi index untuk bar status UI.

        "Aktif" = masih muncul di sisiran penuh terakhir DAN statusnya salah satu
        ACTIVE_STATUSES; selebihnya dihitung "sudah pindah" (moved_by_status).
        """
        with self._lock:
            conn = self._connect()
            marks = ",".join("?" for _ in ACTIVE_STATUSES)
            active: Dict[str, int] = {}
            moved: Dict[str, int] = {}
            rows = conn.execute(
                "SELECT UPPER(status) AS s, COUNT(*) AS n, "
                "CASE WHEN missing_since IS NULL "
                f"AND UPPER(status) IN ({marks}) THEN 0 ELSE 1 END AS moved "
                "FROM index_orders GROUP BY 1, 3",
                ACTIVE_STATUSES,
            ).fetchall()
            for item in rows:
                bucket = moved if int(item["moved"]) else active
                key = str(item["s"])
                bucket[key] = bucket.get(key, 0) + int(item["n"])
            row = conn.execute(
                "SELECT COUNT(*) AS total, MAX(last_seen) AS last_update, "
                "MIN(first_seen) AS first_seen FROM index_orders"
            ).fetchone()
            meta = {
                str(item["key"]): str(item["value"])
                for item in conn.execute("SELECT key, value FROM index_meta").fetchall()
            }
        watermarks: Dict[str, float] = {}
        for key, value in meta.items():
            if key.startswith("watermark:"):
                try:
                    watermarks[key.split(":", 1)[1]] = float(value)
                except ValueError:
                    continue
        size = 0
        try:
            size = os.path.getsize(self.path)
        except OSError:
            pass
        return {
            "path": self.path,
            "total": int(row["total"] or 0),
            "active": sum(active.values()),
            "missing": sum(moved.values()),
            "by_status": active,
            "moved_by_status": moved,
            "last_update": float(row["last_update"]) if row["last_update"] else None,
            "first_seen": float(row["first_seen"]) if row["first_seen"] else None,
            "watermarks": watermarks,
            "size_bytes": size,
        }
