"""
Ginee Open API client (MODUL TERISOLASI).

Hanya dipakai oleh `routes/ginee_api_beta.py` (menu "Ginee API Sync (Beta)").
Tidak ada fitur lain di aplikasi ini yang mengimpor modul ini.

Isi modul:
  * Pembacaan konfigurasi dari environment variable:
      GINEE_ACCESS_KEY, GINEE_SECRET_KEY, GINEE_BASE_URL, GINEE_COUNTRY
      (+ beberapa override opsional, lihat get_config()).
  * Helper signature autentikasi Ginee Open API (skema resmi doc.ginee.com:
    base64(HMAC_SHA256(secretKey, "POST$/path$")) di header Authorization).
  * HTTP client tipis (httpx) untuk memanggil endpoint Ginee.
  * Parser fleksibel untuk response Ginee (nama field bisa berbeda
    antar versi / channel, jadi pencarian field dibuat longgar).

Endpoint default mengikuti daftar izin API akun di dashboard Ginee
(Open Platform -> daftar endpoint, modul "Ginee OMS / Manajemen Pesanan"),
yang memakai prefix /openapi/v3/oms/:

    GetOrders V3      : POST /openapi/v3/oms/order/list              (paging nextCursor)
    GetOrder V3       : POST /openapi/v3/oms/order/item/batch-get    (detail + SKU + resi)
    PrintAWB V3       : POST /openapi/v3/oms/order/print             (1 orderId, documentType LABEL/PACKAGE)
    PrintFastAWB V3   : POST /openapi/v3/oms/order/fast-print        (1 orderId, documentType SHIPPING_LABEL)

Catatan penting (hasil uji langsung ke api.ginee.com):
  * Prefix "/openapi/oms/..." (tanpa v3) -> HTTP 404; yang benar
    "/openapi/v3/oms/...".
  * GetOrders V3 wajib createSince + createTo (epoch detik atau ISO "...Z"),
    ukuran halaman pakai `size` (maks 100, `pageSize` diabaikan),
    filter status pakai `orderStatus`, halaman berikutnya pakai
    `nextCursor` (string "epochMs#orderId" dari response sebelumnya).
  * PrintAWB V3 / PrintFastAWB V3 hanya menerima SATU `orderId` per request
    dan membalas data.pdfUrl + data.logisticsInfos.

Gaya lain tetap bisa dipilih lewat GINEE_API_STYLE:
  doc_v2    -> endpoint di doc.ginee.com (/openapi/order/v2/list-order,
               /openapi/order/v1/print) bila akun diberi izin ke sana.
  legacy_v3 -> path lama (/openapi/order/v3/getOrders, printAWB, printFastAWB).

Skema signature & nama path endpoint bisa dioverride lewat .env tanpa
menyentuh kode, dan endpoint POST /api/ginee-v3/diagnose bisa dipakai
untuk menguji mode signature satu per satu.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import time
from typing import Any, Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlsplit

import httpx

# ---------------------------------------------------------------------------
# Default konfigurasi
# ---------------------------------------------------------------------------
DEFAULT_BASE_URL = "https://api.ginee.com"

# --- Endpoint OMS V3 (daftar izin API di dashboard Ginee) -----------------
# GetOrders V3    : POST /openapi/v3/oms/order/list
# GetOrder V3     : POST /openapi/v3/oms/order/item/batch-get
# PrintAWB V3     : POST /openapi/v3/oms/order/print
# PrintFastAWB V3 : POST /openapi/v3/oms/order/fast-print
OMS_LIST_ORDER_PATH = "/openapi/v3/oms/order/list"
OMS_BATCH_GET_PATH = "/openapi/v3/oms/order/item/batch-get"
OMS_PRINT_ORDER_PATH = "/openapi/v3/oms/order/print"
OMS_PRINT_FAST_PATH = "/openapi/v3/oms/order/fast-print"

# --- Endpoint doc.ginee.com -> API Reference -> OMS Order -----------------
# ListOrder : POST /openapi/order/v2/list-order  (paging pakai nextCursor)
# PrintOrder: POST /openapi/order/v1/print       (per orderId + documentType)
DEFAULT_LIST_ORDER_PATH = "/openapi/order/v2/list-order"
DEFAULT_PRINT_ORDER_PATH = "/openapi/order/v1/print"

# Path lama (internal v3). Tidak tercantum di dokumentasi resmi Ginee dan
# membalas "Access denied" bila akun tidak diberi izin ke path ini.
LEGACY_GET_ORDERS_PATH = "/openapi/order/v3/getOrders"
LEGACY_PRINT_AWB_PATH = "/openapi/order/v3/printAWB"
LEGACY_PRINT_FAST_AWB_PATH = "/openapi/order/v3/printFastAWB"

# Default = OMS V3 karena hanya ini yang muncul di daftar izin akun.
DEFAULT_GET_ORDERS_PATH = OMS_LIST_ORDER_PATH
DEFAULT_PRINT_AWB_PATH = OMS_PRINT_ORDER_PATH
DEFAULT_PRINT_FAST_AWB_PATH = OMS_PRINT_FAST_PATH
DEFAULT_BATCH_GET_PATH = OMS_BATCH_GET_PATH

# documentType untuk PrintAWB: LABEL / PACKAGE (doc.ginee.com Dictionary).
DEFAULT_PRINT_DOCUMENT_TYPE = "LABEL"
# PrintFastAWB V3 hanya menerima SHIPPING_LABEL
# ("Document Type only supports SHIPPING_LABEL").
DEFAULT_FAST_PRINT_DOCUMENT_TYPE = "SHIPPING_LABEL"

DEFAULT_API_VERSION = "3.0"
DEFAULT_AUTH_MODE = "ginee_hmac_base64"
DEFAULT_COUNTRY = "ID"  # X-Advai-Country: ID / CN / PH / VN / TH / MY

# Gaya request/response:
#   oms_v3    -> endpoint yang ada di daftar izin akun (/openapi/v3/oms/...):
#                createSince/createTo + size + nextCursor, print 1 orderId
#   doc_v2    -> endpoint doc.ginee.com (/openapi/order/v2/list-order,
#                /openapi/order/v1/print), paging nextCursor
#   legacy_v3 -> endpoint lama (pageNo/pageSize + printFastAWB batch orderIds)
API_STYLES = ("oms_v3", "doc_v2", "legacy_v3")
DEFAULT_API_STYLE = "oms_v3"

# --- Dashboard internal Ginee (erp.ginee.com) ------------------------------
# Open API Ginee TIDAK bisa mencetak label channel Shopee (teruji 28-12-2026:
# "Printing does not support custom templates" untuk semua shop & ekspedisi
# Shopee, sementara TikTok/Lazada normal). Dashboard Ginee sendiri bisa, lewat
# endpoint internal yang memakai sesi login (Bearer token), bukan HMAC:
#
#   POST {dashboard_base_url}/saas/order-print/create
#        {"docType":"SHIPPING_LABEL","executeType":"SYNC","orderIds":[...]}
#   -> data.docContents = [URL PDF gabungan di CDN Ginee]
#
# Hasil uji live 28-12-2026 (akun operator): 10 order Shopee -> 1 PDF 10 halaman
# (418 KB); 1.200 orderId sekali panggil masih SUCCESS; 1.400 orderId kena
# HTTP 504 (gateway timeout, file terlalu lama dibuat); 1.600+ dibalas
# PARAMETER_ERROR "File gagal disediakan, Coba lagi nanti". Jadi chunk aman
# dipakai 500 orderId per panggilan.
DASHBOARD_BASE_URL = "https://erp.ginee.com"
DASHBOARD_PRINT_PATH = "/saas/order-print/create"
DASHBOARD_PRINT_DOC_TYPE = "SHIPPING_LABEL"
DASHBOARD_EXECUTE_TYPE = "SYNC"
DASHBOARD_CHUNK_SIZE = 500
DASHBOARD_MAX_CHUNK_SIZE = 1000

# Mode signature yang didukung (bisa dipilih lewat GINEE_AUTH_MODE,
# atau diuji otomatis lewat endpoint /api/ginee-v3/diagnose).
AUTH_MODES = (
    # Skema RESMI Ginee Open API (doc.ginee.com -> Get Started):
    #   signData  = HttpMethod + "$" + RequestUri + "$"
    #               contoh: POST$/openapi/order/v2/list-order$
    #   signature = base64(HMAC_SHA256(secretKey, signData))
    #   header    = Authorization: {accessKey}:{signature}
    #               X-Advai-Country: ID
    #   (header X-Advai-Date sudah dihapus Ginee sejak changelog 2021-01-01)
    "ginee_hmac_base64",
    "hmac_sha256_hex",     # legacy: HMAC-SHA256(secretKey, accessKey + timestamp + body) -> hex lowercase
    "hmac_sha256_upper",   # sama seperti di atas, tapi hex UPPERCASE
    "hmac_sha256_base64",  # sama seperti di atas, tapi base64
    "md5_plain",           # MD5(accessKey + secretKey + timestamp) -> hex lowercase
)

# Nama key parameter request untuk gaya `legacy_v3` (pageNo/pageSize).
# Bisa dioverride total lewat env GINEE_ORDER_PARAM_KEYS (JSON object dengan
# nama key yang sama). Untuk gaya `doc_v2` nama key mengikuti dokumentasi
# resmi (size / orderStatus / createSince / nextCursor / ...).
DEFAULT_ORDER_PARAM_KEYS = {
    "page": "pageNo",
    "page_size": "pageSize",
    "status": "orderStatus",
    "date_from": "orderCreateStartTime",
    "date_to": "orderCreateEndTime",
    "shop_ids": "shopIds",
    "courier": "courierCode",
}

# Key yang biasa dipakai Ginee untuk membungkus daftar data / total.
_LIST_KEYS = (
    "list", "records", "rows", "orders", "items", "content",
    "dataList", "orderList", "result", "resultList",
)
_TOTAL_KEYS = (
    "total", "totalCount", "total_count", "totalNum", "totalSize",
    "totalElements", "count", "totalRecord",
)



# ---------------------------------------------------------------------------
# Environment
# ---------------------------------------------------------------------------
def _project_root() -> str:
    # routes/ginee_v3_client.py -> root project = 2 level ke atas
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_local_env() -> None:
    """Memuat file `.env` dan `.env.ginee` di root project (khusus key GINEE_*).

    `.env.ginee` dibaca terakhir dan tidak ikut git (ada di .gitignore), jadi
    kredensial Ginee bisa disimpan terpisah dari `.env` yang ter-commit.
    Sengaja tidak memakai python-dotenv supaya tidak menambah dependency dan
    tidak menyentuh variabel milik fitur lain.
    """
    root = _project_root()
    for name in (".env", ".env.ginee"):
        env_path = os.path.join(root, name)
        if not os.path.isfile(env_path):
            continue
        try:
            with open(env_path, "r", encoding="utf-8-sig") as fh:
                for raw_line in fh:
                    line = raw_line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, value = line.split("=", 1)
                    key = key.strip()
                    if not key.upper().startswith("GINEE_"):
                        continue
                    value = value.strip().strip('"').strip("'")
                    if not value:
                        continue
                    os.environ[key] = value
        except Exception as exc:  # pragma: no cover - hanya log
            print(f"[GINEE BETA] Gagal membaca {name}: {exc}")


def _env_json(name: str) -> Dict[str, Any]:
    raw = os.getenv(name, "").strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception as exc:
        print(f"[GINEE BETA] Env {name} bukan JSON valid: {exc}")
        return {}


def _strip_bearer(value: str) -> str:
    """Token sesi dashboard Ginee: terima `Bearer eyJ...` maupun `eyJ...`."""
    text = (value or "").strip().strip('"').strip("'")
    if text.lower().startswith("bearer "):
        text = text[7:].strip()
    return text


def get_config() -> Dict[str, Any]:
    load_local_env()
    auth_mode = (os.getenv("GINEE_AUTH_MODE") or DEFAULT_AUTH_MODE).strip().lower()
    if auth_mode not in AUTH_MODES:
        auth_mode = DEFAULT_AUTH_MODE

    param_keys = dict(DEFAULT_ORDER_PARAM_KEYS)
    param_keys.update(_env_json("GINEE_ORDER_PARAM_KEYS"))

    get_orders_path = (
        os.getenv("GINEE_GET_ORDERS_PATH") or DEFAULT_GET_ORDERS_PATH
    ).strip()
    print_awb_path = (os.getenv("GINEE_PRINT_AWB_PATH") or DEFAULT_PRINT_AWB_PATH).strip()
    print_fast_awb_path = (
        os.getenv("GINEE_PRINT_FAST_AWB_PATH") or DEFAULT_PRINT_FAST_AWB_PATH
    ).strip()
    batch_get_path = (os.getenv("GINEE_BATCH_GET_PATH") or DEFAULT_BATCH_GET_PATH).strip()

    # Gaya request/response. Bila GINEE_API_STYLE tidak diset, ditebak dari
    # bentuk path: "/v3/oms/" -> oms_v3, "/v3/" lain -> legacy_v3, sisanya doc_v2.
    api_style = (os.getenv("GINEE_API_STYLE") or "").strip().lower()
    if api_style not in API_STYLES:
        if "/v3/oms/" in get_orders_path:
            api_style = "oms_v3"
        elif "/v3/" in get_orders_path:
            api_style = "legacy_v3"
        else:
            api_style = "doc_v2"

    return {
        "access_key": (os.getenv("GINEE_ACCESS_KEY") or "").strip(),
        "secret_key": (os.getenv("GINEE_SECRET_KEY") or "").strip(),
        "base_url": (os.getenv("GINEE_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/"),
        "country": (os.getenv("GINEE_COUNTRY") or DEFAULT_COUNTRY).strip().upper(),
        "auth_mode": auth_mode,
        "api_style": api_style,
        "api_version": (os.getenv("GINEE_API_VERSION") or DEFAULT_API_VERSION).strip(),
        "signature_header": (os.getenv("GINEE_SIGNATURE_HEADER") or "signature").strip(),
        "timestamp_unit": (os.getenv("GINEE_TIMESTAMP_UNIT") or "ms").strip().lower(),
        "get_orders_path": get_orders_path,
        "print_awb_path": print_awb_path,
        "print_fast_awb_path": print_fast_awb_path,
        "batch_get_path": batch_get_path,
        "print_document_type": (
            os.getenv("GINEE_PRINT_DOCUMENT_TYPE") or DEFAULT_PRINT_DOCUMENT_TYPE
        ).strip().upper(),
        "print_fast_document_type": (
            os.getenv("GINEE_PRINT_FAST_DOCUMENT_TYPE") or DEFAULT_FAST_PRINT_DOCUMENT_TYPE
        ).strip().upper(),
        "order_param_keys": param_keys,
        "get_orders_extra": _env_json("GINEE_GET_ORDERS_EXTRA"),
        "list_order_extra": _env_json("GINEE_LIST_ORDER_EXTRA"),
        "print_awb_extra": _env_json("GINEE_PRINT_AWB_EXTRA"),
        "print_order_extra": _env_json("GINEE_PRINT_ORDER_EXTRA"),
        "batch_get_extra": _env_json("GINEE_BATCH_GET_EXTRA"),
        "extra_headers": _env_json("GINEE_EXTRA_HEADERS"),
        "timeout": float(os.getenv("GINEE_TIMEOUT_SECONDS") or 60),
        "page_size": int(os.getenv("GINEE_PAGE_SIZE") or 100),
        "batch_get_chunk": int(os.getenv("GINEE_BATCH_GET_CHUNK") or 100),
        "label_chunk_size": int(os.getenv("GINEE_LABEL_CHUNK_SIZE") or 50),
        # Jumlah order yang dicetak PARALEL saat job label (PrintFastAWB hanya
        # menerima 1 orderId/request). QPS izin Ginee: PrintFastAWB 20,
        # PrintAWB 5 — lajunya dijaga `_RateGate` di ginee_api_beta, jadi
        # angka ini hanya menentukan berapa panggilan yang menunggu bersamaan.
        "print_concurrency": int(os.getenv("GINEE_PRINT_CONCURRENCY") or 4),
        # Sesi dashboard Ginee (erp.ginee.com) — dipakai untuk mencetak label
        # Shopee yang ditolak Open API. Token = header `authorization: Bearer ...`
        # dari request dashboard (lihat DASHBOARD_PRINT_PATH di atas).
        "dashboard_base_url": (
            os.getenv("GINEE_DASHBOARD_BASE_URL") or DASHBOARD_BASE_URL
        ).strip().rstrip("/"),
        "dashboard_token": _strip_bearer(os.getenv("GINEE_DASHBOARD_TOKEN") or ""),
        "dashboard_print_path": (
            os.getenv("GINEE_DASHBOARD_PRINT_PATH") or DASHBOARD_PRINT_PATH
        ).strip(),
        "dashboard_chunk_size": int(
            os.getenv("GINEE_DASHBOARD_CHUNK_SIZE") or DASHBOARD_CHUNK_SIZE
        ),
    }


def is_configured(cfg: Optional[Dict[str, Any]] = None) -> bool:
    cfg = cfg or get_config()
    return bool(cfg["access_key"] and cfg["secret_key"])


def mask_secret(value: str, keep_start: int = 4, keep_end: int = 4) -> str:
    value = value or ""
    if len(value) <= keep_start + keep_end:
        return "*" * len(value)
    return f"{value[:keep_start]}{'*' * (len(value) - keep_start - keep_end)}{value[-keep_end:]}"


# ---------------------------------------------------------------------------
# Signature
# ---------------------------------------------------------------------------
def _timestamp(cfg: Dict[str, Any]) -> str:
    now = time.time()
    if cfg.get("timestamp_unit") == "s":
        return str(int(now))
    return str(int(now * 1000))


def build_signature(secret_key: str, message: str, mode: str) -> str:
    """Membuat signature sesuai `mode`.

    Mode default `ginee_hmac_base64` (skema resmi di doc.ginee.com):
        signature = base64(HMAC_SHA256(key=secretKey, msg=signData))
        signData  = HttpMethod + "$" + RequestUri + "$"

    Mode legacy `hmac_sha256_hex` dkk. dipertahankan hanya untuk diagnose.
    """
    secret = (secret_key or "").encode("utf-8")
    msg = (message or "").encode("utf-8")

    if mode == "md5_plain":
        return hashlib.md5((message or "").encode("utf-8")).hexdigest()

    digest = hmac.new(secret, msg, hashlib.sha256).digest()
    if mode in ("hmac_sha256_base64", "ginee_hmac_base64"):
        return base64.b64encode(digest).decode("ascii")
    if mode == "hmac_sha256_upper":
        return digest.hex().upper()
    return digest.hex()


def _sign_path(path: str) -> str:
    """Ambil bagian path (tanpa host & query) untuk ditandatangani."""
    raw = (path or "/").strip()
    if raw.lower().startswith(("http://", "https://")):
        raw = urlsplit(raw).path or "/"
    raw = raw.split("?", 1)[0] or "/"
    if not raw.startswith("/"):
        raw = "/" + raw
    return raw


def build_sign_data(method: str, path: str) -> str:
    """signData resmi Ginee: `POST$/openapi/order/v2/list-order$`."""
    return f"{str(method or 'POST').upper()}${_sign_path(path)}$"


def build_auth_headers(
    cfg: Dict[str, Any],
    body_str: str,
    mode: Optional[str] = None,
    method: str = "POST",
    path: str = "/",
) -> Dict[str, str]:
    """Header autentikasi Ginee Open API."""
    mode = (mode or cfg["auth_mode"]).lower()
    access_key = cfg["access_key"]
    secret_key = cfg["secret_key"]
    extra = cfg.get("extra_headers") or {}

    if mode == "ginee_hmac_base64":
        # Skema resmi Ginee Open API (Get Started).
        signature = build_signature(secret_key, build_sign_data(method, path), mode)
        headers = {
            "Content-Type": "application/json",
            "X-Advai-Country": cfg.get("country") or DEFAULT_COUNTRY,
            "Authorization": f"{access_key}:{signature}",
        }
        if isinstance(extra, dict):
            for k, v in extra.items():
                headers[str(k)] = str(v)
        return headers

    # --- Mode legacy (hanya untuk diagnose) ---
    ts = _timestamp(cfg)
    if mode == "md5_plain":
        message = f"{access_key}{secret_key}{ts}"
    else:
        message = f"{access_key}{ts}{body_str}"

    signature = build_signature(secret_key, message, mode)

    headers = {
        "Content-Type": "application/json",
        "accessKey": access_key,
        "timestamp": ts,
        cfg.get("signature_header") or "signature": signature,
        "version": str(cfg.get("api_version") or DEFAULT_API_VERSION),
    }
    if isinstance(extra, dict):
        for k, v in extra.items():
            headers[str(k)] = str(v)
    return headers


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------
# Ginee membalas HTTP 429 ("The service is busy or you may have reached the
# request rate limitation") saat kuota QPS habis — bisa terjadi karena worker
# index lokal sedang menyisir di latar belakang. Coba ulang beberapa kali
# dengan jeda singkat sebelum menyerah, supaya job operator tidak gagal.
RETRY_STATUS_CODES = (429, 503)
RETRY_DELAYS_SECONDS = (1.0, 2.5, 4.0)


async def ginee_request(
    cfg: Dict[str, Any],
    path: str,
    payload: Optional[Dict[str, Any]] = None,
    method: str = "POST",
    auth_mode: Optional[str] = None,
    timeout: Optional[float] = None,
) -> Tuple[int, Any, str]:
    """Kirim request ke Ginee. Return (status_code, parsed_json_or_none, raw_text)."""
    body_str = json.dumps(payload or {}, separators=(",", ":"), ensure_ascii=False)
    if path.startswith("http"):
        url = path
    else:
        url = f"{cfg['base_url']}/{path.lstrip('/')}"
    headers = build_auth_headers(
        cfg, body_str, mode=auth_mode, method=method, path=path
    )

    async with httpx.AsyncClient(timeout=timeout or cfg.get("timeout", 60)) as client:
        attempts = len(RETRY_DELAYS_SECONDS) + 1
        for attempt in range(attempts):
            response = await client.request(
                method.upper(),
                url,
                content=body_str.encode("utf-8"),
                headers=headers,
            )
            if response.status_code not in RETRY_STATUS_CODES or attempt >= attempts - 1:
                break
            await asyncio.sleep(RETRY_DELAYS_SECONDS[attempt])

    raw_text = response.text or ""
    try:
        parsed: Any = response.json()
    except Exception:
        parsed = None
    return response.status_code, parsed, raw_text


def looks_like_success(status_code: int, parsed: Any) -> bool:
    if status_code < 200 or status_code >= 300:
        return False
    if not isinstance(parsed, dict):
        return True
    for key in ("code", "status", "errCode", "errorCode", "retCode"):
        if key in parsed:
            value = str(parsed.get(key)).strip().lower()
            if value in ("0", "200", "ok", "success", "true", "0000", "000000"):
                return True
            if value.isdigit() and int(value) in (0, 200):
                return True
            return False
    # tidak ada field code -> anggap sukses selama 2xx
    return True


def describe_error(status_code: int, parsed: Any, raw_text: str) -> str:
    if isinstance(parsed, dict):
        for key in ("message", "msg", "errorMsg", "errorMessage", "error", "errMsg"):
            value = parsed.get(key)
            if isinstance(value, str) and value.strip():
                return f"HTTP {status_code}: {value.strip()}"
        return f"HTTP {status_code}: {json.dumps(parsed, ensure_ascii=False)[:300]}"
    return f"HTTP {status_code}: {(raw_text or '')[:300]}"


# ---------------------------------------------------------------------------
# Parser fleksibel
# ---------------------------------------------------------------------------
def _dig(node: Any, dotted: str) -> Any:
    current = node
    for part in dotted.split("."):
        if isinstance(current, dict) and part in current:
            current = current[part]
        else:
            return None
    return current


def _pick(node: Any, keys: Iterable[str]) -> Optional[str]:
    if not isinstance(node, dict):
        return None
    for key in keys:
        value = _dig(node, key)
        if value is None or isinstance(value, bool):
            continue
        if isinstance(value, (int, float)):
            return str(int(value)) if float(value).is_integer() else str(value)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _pick_int(node: Any, keys: Iterable[str], default: int = 0) -> int:
    if not isinstance(node, dict):
        return default
    for key in keys:
        value = _dig(node, key)
        if value is None or isinstance(value, bool):
            continue
        if isinstance(value, (int, float)):
            return int(value)
        if isinstance(value, str) and value.strip():
            try:
                return int(float(value.strip().replace(",", "")))
            except Exception:
                continue
    return default


def _find_list_of_dicts(node: Any, depth: int = 0) -> Optional[List[Dict[str, Any]]]:
    if depth > 5 or node is None:
        return None
    if isinstance(node, list):
        if node and all(isinstance(x, dict) for x in node[:5]):
            return node  # type: ignore[return-value]
        return None
    if isinstance(node, dict):
        for key in _LIST_KEYS:
            if key in node:
                found = _find_list_of_dicts(node[key], depth + 1)
                if found is not None:
                    return found
        for value in node.values():
            if isinstance(value, (list, dict)):
                found = _find_list_of_dicts(value, depth + 1)
                if found is not None:
                    return found
    return None


def _find_int(node: Any, keys: Iterable[str], depth: int = 0) -> Optional[int]:
    if depth > 5 or node is None:
        return None
    if isinstance(node, dict):
        for key in keys:
            if key in node:
                value = node[key]
                if isinstance(value, bool):
                    continue
                if isinstance(value, (int, float)):
                    return int(value)
                if isinstance(value, str) and value.strip().isdigit():
                    return int(value.strip())
        for value in node.values():
            if isinstance(value, (dict, list)):
                found = _find_int(value, keys, depth + 1)
                if found is not None:
                    return found
    elif isinstance(node, list):
        for value in node[:3]:
            found = _find_int(value, keys, depth + 1)
            if found is not None:
                return found
    return None


def extract_orders_page(payload: Any) -> Tuple[List[Dict[str, Any]], Optional[int]]:
    """Ambil (list_order_mentah, total) dari response ListOrder/GetOrders."""
    orders = _find_list_of_dicts(payload) or []
    total = _find_int(payload, _TOTAL_KEYS)
    return orders, total


def extract_next_cursor(payload: Any) -> Optional[Any]:
    """Ambil `data.nextCursor` dari response GetOrders/ListOrder.

    Bentuknya bisa string ("1798012218000#SO6B2B7D...") pada OMS V3 maupun
    list pada v2. Return None bila halaman terakhir / tidak ada cursor.
    """
    if not isinstance(payload, dict):
        return None
    data = payload.get("data")
    cursor = _dig(data, "nextCursor") if isinstance(data, dict) else None
    if isinstance(cursor, str) and cursor.strip():
        return cursor.strip()
    if isinstance(cursor, list) and cursor:
        return cursor
    return None



_ITEM_KEYS = (
    "items", "orderItems", "itemList", "orderItemList", "skuList",
    "products", "productList", "details", "orderDetails", "goodsList",
)

_SKU_KEYS = (
    "sellerSku", "sellerSKU", "sku", "msku", "skuCode", "skuNo", "itemSku",
    "productSku", "sellerSkuCode", "skuName", "model", "code",
)
_PRODUCT_NAME_KEYS = (
    "productName", "itemName", "name", "title", "skuName", "variation",
    "productTitle", "itemTitle",
)
_QTY_KEYS = ("qty", "quantity", "itemQuantity", "count", "num", "amount", "number")


def _normalize_items(raw: Dict[str, Any]) -> List[Dict[str, Any]]:
    raw_items: List[Dict[str, Any]] = []
    for key in _ITEM_KEYS:
        value = raw.get(key)
        if isinstance(value, list) and value:
            raw_items = [x for x in value if isinstance(x, dict)]
            break
    items: List[Dict[str, Any]] = []
    for item in raw_items:
        sku = _pick(item, _SKU_KEYS) or ""
        name = _pick(item, _PRODUCT_NAME_KEYS) or ""
        qty = _pick_int(item, _QTY_KEYS, default=1) or 1
        items.append({"sku": sku, "name": name, "qty": qty})
    return items


def _first_logistics(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Entri pertama `logisticsInfos` (OMS V3: resi + nama kurir ada di sini)."""
    infos = raw.get("logisticsInfos")
    if isinstance(infos, list):
        for info in infos:
            if isinstance(info, dict):
                return info
    if isinstance(infos, dict):
        return infos
    return {}


def normalize_order(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Menyeragamkan field order Ginee menjadi bentuk bersih yang dipakai UI."""
    logistics = _first_logistics(raw)
    order_id = _pick(raw, [
        "orderId", "order_id", "id", "orderNo", "orderSn",
    ]) or ""
    order_sn = _pick(raw, [
        "orderSn", "order_sn", "orderNumber", "channelOrderNo", "channelOrderId",
        "externalOrderSn", "externalOrderId", "orderNo", "orderCode",
    ]) or order_id
    tracking = _pick(raw, [
        "trackingNumber", "trackingNo", "awbNumber", "awbNo", "awb",
        "lastMileTrackingNumber", "shippingTrackingNumber",
        "shipment.trackingNumber", "logistics.trackingNumber",
        "package.trackingNumber",
    ]) or _pick(logistics, [
        "logisticsTrackingNumber", "trackingNumber", "waybillNumber",
        "invoiceNumber", "lastMileTrackingNumber",
    ]) or ""
    courier = _pick(raw, [
        "courierName", "courier", "logisticsName", "logisticsProvider",
        "expressCompany", "shippingCarrier", "carrierName", "carrier",
        "shipment.courierName", "logistics.courierName", "channelLogisticsName",
    ]) or _pick(logistics, [
        "logisticsProviderName", "logisticsProvider", "logisticsName",
        "courierName", "shippingType",
    ]) or ""
    shop_name = _pick(raw, [
        "shopName", "storeName", "shop.name", "store.name", "channel.shopName",
        "shop.shopName", "store.storeName",
    ]) or ""
    note = _pick(raw, [
        "buyerNote", "buyerMessage", "note", "remark", "orderNote", "sellerNote",
        "orderRemark", "customerNote",
    ]) or ""
    status = _pick(raw, ["orderStatus", "status", "statusName", "orderStatusName"]) or ""
    # OMS V3 (batch-get) menaruh status cetak label di `printInfo`:
    #   labelPrintStatus = PRINTED / NOT_PRINTED, labelPrintTime = ISO datetime.
    print_info = raw.get("printInfo") if isinstance(raw.get("printInfo"), dict) else {}
    label_status = _pick(print_info, [
        "labelPrintStatus", "labelStatus", "printStatus", "waybillPrintStatus",
    ]) or ""
    label_time = _pick(print_info, [
        "labelPrintTime", "labelPrintAt", "printTime",
    ]) or ""
    channel = _pick(raw, [
        "channelId", "channel", "channelCode", "channelName", "platform",
    ]) or ""
    external_sn = _pick(raw, [
        "externalOrderSn", "externalOrderId", "channelOrderNo", "externalOrderNo",
    ]) or ""
    package_id = _pick(logistics, [
        "packageId", "packageNo", "logisticsId", "logisticsNo",
    ]) or ""

    return {
        "orderId": str(order_id),
        "orderSn": str(order_sn),
        "trackingNumber": str(tracking),      # diisi dari teks label jika kosong
        "courier": str(courier),
        "shopName": str(shop_name),
        "status": str(status),
        "note": str(note),
        "items": _normalize_items(raw),
        "channel": str(channel),              # SHOPEE_ID / TIKTOK_ID / ...
        "externalOrderSn": str(external_sn),  # No. pesanan di marketplace
        "packageId": str(package_id),         # No. paket Ginee (OFG...)
        "labelPrintStatus": str(label_status),
        "labelPrintTime": str(label_time),
    }


def collect_pdf_urls(
    node: Any,
    out: Optional[List[str]] = None,
    depth: int = 0,
) -> List[str]:
    """Kumpulkan semua URL PDF (presigned URL OSS Ginee) dari response."""
    if out is None:
        out = []
    if depth > 8:
        return out
    if isinstance(node, str):
        text = node.strip()
        low = text.lower()
        if text.startswith("http") and (".pdf" in low or "pdf" in low or "oss" in low):
            if text not in out:
                out.append(text)
    elif isinstance(node, dict):
        for value in node.values():
            collect_pdf_urls(value, out, depth + 1)
    elif isinstance(node, list):
        for value in node:
            collect_pdf_urls(value, out, depth + 1)
    return out


def build_orders_payload(
    cfg: Dict[str, Any],
    page_no: int,
    page_size: int,
    status: Optional[str] = None,
    date_from_ms: Optional[int] = None,
    date_to_ms: Optional[int] = None,
    shop_ids: Optional[List[str]] = None,
    courier: Optional[str] = None,
) -> Dict[str, Any]:
    keys = cfg.get("order_param_keys") or DEFAULT_ORDER_PARAM_KEYS
    payload: Dict[str, Any] = {
        keys.get("page", "pageNo"): page_no,
        keys.get("page_size", "pageSize"): page_size,
    }
    if status and str(status).upper() not in ("ALL", "*", ""):
        payload[keys.get("status", "orderStatus")] = status
    if date_from_ms:
        payload[keys.get("date_from", "orderCreateStartTime")] = date_from_ms
    if date_to_ms:
        payload[keys.get("date_to", "orderCreateEndTime")] = date_to_ms
    if shop_ids:
        payload[keys.get("shop_ids", "shopIds")] = shop_ids
    if courier:
        payload[keys.get("courier", "courierCode")] = courier
    extra = cfg.get("get_orders_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


def build_print_awb_payload(cfg: Dict[str, Any], order_ids: List[str]) -> Dict[str, Any]:
    payload: Dict[str, Any] = {"orderIds": [str(x) for x in order_ids]}
    extra = cfg.get("print_awb_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload



# ---------------------------------------------------------------------------
# Builder payload ENDPOINT RESMI (doc.ginee.com -> OMS Order)
# ---------------------------------------------------------------------------
def ms_to_iso_utc(ms: int) -> str:
    """Epoch milidetik -> 'YYYY-MM-DDTHH:MM:SSZ' (format waktu yang dipakai Ginee)."""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(ms) / 1000.0))


def build_list_order_payload(
    cfg: Dict[str, Any],
    size: int = 100,
    status: Optional[str] = None,
    create_since: Optional[str] = None,
    create_to: Optional[str] = None,
    last_update_since: Optional[str] = None,
    last_update_to: Optional[str] = None,
    shop_ids: Optional[List[str]] = None,
    order_numbers: Optional[List[str]] = None,
    channel: Optional[str] = None,
    next_cursor: Optional[List[Any]] = None,
) -> Dict[str, Any]:
    """Body untuk POST /openapi/order/v2/list-order (ListOrder).

    Aturan dokumentasi resmi:
      * `size` maksimal 100.
      * Wajib ada salah satu dari `createSince` atau `lastUpdateSince`.
      * Rentang createSince..createTo / lastUpdateSince..lastUpdateTo maksimal
        15 hari.
      * Halaman berikutnya diambil dengan mengirim ulang `nextCursor` dari
        response halaman sebelumnya.
    """
    payload: Dict[str, Any] = {"size": max(1, min(int(size or 100), 100))}
    if status and str(status).upper() not in ("ALL", "*", ""):
        payload["orderStatus"] = str(status).upper()
    if create_since:
        payload["createSince"] = create_since
    if create_to:
        payload["createTo"] = create_to
    if last_update_since:
        payload["lastUpdateSince"] = last_update_since
    if last_update_to:
        payload["lastUpdateTo"] = last_update_to
    if shop_ids:
        payload["shopIdList"] = [str(x) for x in shop_ids]
    if order_numbers:
        payload["orderNumbers"] = [str(x) for x in order_numbers]
    if channel:
        payload["channel"] = str(channel)
    if next_cursor:
        payload["nextCursor"] = next_cursor
    extra = cfg.get("list_order_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


def build_print_order_payload(
    cfg: Dict[str, Any],
    order_id: str,
    document_type: Optional[str] = None,
) -> Dict[str, Any]:
    """Body untuk POST /openapi/order/v1/print (PrintOrder, satu orderId).

    documentType mengikuti Dictionary -> Document Type: LABEL / PACKAGE.
    """
    payload: Dict[str, Any] = {
        "orderId": str(order_id),
        "documentType": (
            document_type
            or cfg.get("print_document_type")
            or DEFAULT_PRINT_DOCUMENT_TYPE
        ),
    }
    extra = cfg.get("print_order_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


# ---------------------------------------------------------------------------
# Builder payload OMS V3 (daftar izin API di dashboard Ginee)
#   GetOrders V3    POST /openapi/v3/oms/order/list
#   GetOrder V3     POST /openapi/v3/oms/order/item/batch-get
#   PrintAWB V3     POST /openapi/v3/oms/order/print
#   PrintFastAWB V3 POST /openapi/v3/oms/order/fast-print
# Semua nama parameter di bawah sudah diuji langsung ke api.ginee.com.
# ---------------------------------------------------------------------------
OMS_LIST_MAX_SIZE = 100          # size=200 -> "size must be greater th..." (ditolak)


def build_oms_list_order_payload(
    cfg: Dict[str, Any],
    create_since: str,
    create_to: str,
    size: int = 100,
    status: Optional[str] = None,
    next_cursor: Optional[str] = None,
) -> Dict[str, Any]:
    """Body GetOrders V3.

    * `createSince` + `createTo` WAJIB (epoch detik atau ISO "YYYY-MM-DDTHH:MM:SSZ").
      Tanpa itu Ginee membalas: "PARAMETER_ERROR:Invalid_time.Please add the
      time range condition."
    * Ukuran halaman = `size` (maks 100); `pageSize` diabaikan Ginee.
    * Filter status = `orderStatus` (mis. READY_TO_SHIP).
    * Halaman berikutnya = `nextCursor` (string "epochMs#orderId" dari
      response halaman sebelumnya).
    """
    payload: Dict[str, Any] = {
        "createSince": create_since,
        "createTo": create_to,
        "size": max(1, min(int(size or OMS_LIST_MAX_SIZE), OMS_LIST_MAX_SIZE)),
    }
    if status and str(status).upper() not in ("ALL", "*", ""):
        payload["orderStatus"] = str(status).upper()
    if next_cursor:
        payload["nextCursor"] = str(next_cursor)
    extra = cfg.get("list_order_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


def build_oms_batch_get_payload(
    cfg: Dict[str, Any],
    order_ids: List[str],
) -> Dict[str, Any]:
    """Body GetOrder V3 (`orderIds` array; teruji 100 id sekaligus).

    Response `data` berisi order lengkap: `items[].sku` / `masterSku`,
    `logisticsInfos[].logisticsTrackingNumber` + `logisticsProviderName`,
    `printInfo`, `customerInfo`, dan seterusnya. Endpoint `list` saja tidak
    memuat SKU maupun nomor resi.
    """
    payload: Dict[str, Any] = {"orderIds": [str(x) for x in order_ids]}
    extra = cfg.get("batch_get_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


def build_oms_print_payload(
    cfg: Dict[str, Any],
    order_id: str,
    document_type: Optional[str] = None,
) -> Dict[str, Any]:
    """Body PrintAWB V3 — SATU orderId per request, `documentType` LABEL/PACKAGE.

    Response sukses: data.pdfUrl + data.logisticsInfos.
    """
    payload: Dict[str, Any] = {
        "orderId": str(order_id),
        "documentType": (
            document_type
            or cfg.get("print_document_type")
            or DEFAULT_PRINT_DOCUMENT_TYPE
        ),
    }
    extra = cfg.get("print_order_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


def build_oms_fast_print_payload(
    cfg: Dict[str, Any],
    order_id: str,
) -> Dict[str, Any]:
    """Body PrintFastAWB V3 — SATU orderId, documentType wajib SHIPPING_LABEL.

    Ginee membalas "Document Type only supports SHIPPING_LABEL" untuk nilai lain.
    """
    payload: Dict[str, Any] = {
        "orderId": str(order_id),
        "documentType": (
            cfg.get("print_fast_document_type") or DEFAULT_FAST_PRINT_DOCUMENT_TYPE
        ),
    }
    extra = cfg.get("print_order_extra") or {}
    if isinstance(extra, dict):
        payload.update(extra)
    return payload


# ---------------------------------------------------------------------------
# Dashboard internal Ginee (erp.ginee.com) — cetak label channel Shopee
# ---------------------------------------------------------------------------
def is_dashboard_configured(cfg: Optional[Dict[str, Any]] = None) -> bool:
    """True bila token sesi dashboard Ginee (GINEE_DASHBOARD_TOKEN) sudah diset."""
    cfg = cfg or get_config()
    return bool(cfg.get("dashboard_token"))


def build_dashboard_print_payload(order_ids: List[str]) -> Dict[str, Any]:
    """Body `POST /saas/order-print/create` (dashboard Ginee, executeType SYNC).

    Bentuk ini direkam dari dashboard Ginee saat mencetak label Shopee:
    `executeType: "SYNC"` membuat Ginee langsung membalas URL PDF gabungan di
    `data.docContents` (tanpa polling task).
    """
    return {
        "docType": DASHBOARD_PRINT_DOC_TYPE,
        "executeType": DASHBOARD_EXECUTE_TYPE,
        "orderIds": [str(x) for x in order_ids],
    }


async def dashboard_print_labels(
    cfg: Dict[str, Any],
    order_ids: List[str],
    timeout: float = 180.0,
) -> Tuple[List[str], str]:
    """Minta dashboard Ginee mencetak label untuk `order_ids` (sesi login/Bearer).

    Return (pdf_urls, pesan_error). `pdf_urls` = URL PDF gabungan di CDN Ginee
    (satu URL untuk seluruh orderId di request ini; bisa langsung diunduh tanpa
    login karena OSS presigned). `pesan_error` kosong bila sukses.

    Catatan uji live 28-12-2026: 1.200 orderId sekali panggil masih SUCCESS,
    1.400 kena HTTP 504, 1.600+ -> PARAMETER_ERROR "File gagal disediakan".
    """
    token = cfg.get("dashboard_token") or ""
    if not token:
        return [], "Token sesi dashboard Ginee belum diset (GINEE_DASHBOARD_TOKEN di .env.ginee)."

    base = cfg["dashboard_base_url"]
    url = f"{base}{cfg['dashboard_print_path']}"
    headers = {
        "accept": "application/json, text/plain, */*",
        "accept-language": "id",
        "authorization": f"Bearer {token}",
        "content-type": "application/json",
        "origin": base,
        "referer": f"{base}/order",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "user-agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"
        ),
    }
    body = json.dumps(build_dashboard_print_payload(order_ids), separators=(",", ":"))
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(url, content=body.encode("utf-8"), headers=headers)
    except httpx.TimeoutException:
        return [], (
            f"Timeout {int(timeout)} dtk saat minta cetak {len(order_ids):,} order ke dashboard "
            "Ginee — jumlah order per panggilan terlalu banyak."
        )
    except Exception as exc:
        return [], f"Gagal menghubungi dashboard Ginee ({url}): {exc}"

    raw_text = response.text or ""
    try:
        parsed: Any = response.json()
    except Exception:
        parsed = None

    if response.status_code != 200:
        detail = describe_error(response.status_code, parsed, raw_text)
        if response.status_code == 504:
            detail += " (dashboard Ginee timeout — jumlah order per panggilan terlalu banyak)"
        return [], detail
    if not isinstance(parsed, dict):
        return [], f"Respons dashboard Ginee tidak dikenali: {raw_text[:200]}"

    code = str(parsed.get("code") or "").strip().upper()
    message = str(parsed.get("message") or "").strip()
    if code != "SUCCESS":
        if code == "TOKEN_INVALID":
            return [], (
                "Token sesi dashboard Ginee kadaluarsa atau ditolak (TOKEN_INVALID). Login ulang ke "
                "erp.ginee.com, ambil token Bearer baru (DevTools > Network > klik request order-print "
                "> Copy as cURL > bagian 'authorization: Bearer ...'), lalu perbarui "
                "GINEE_DASHBOARD_TOKEN di .env.ginee dan restart backend."
            )
        if "file gagal disediakan" in message.lower():
            return [], (
                f"Dashboard Ginee gagal menyiapkan file untuk {len(order_ids):,} order ({message}) — "
                "jumlah order per panggilan terlalu banyak."
            )
        return [], f"Dashboard Ginee menolak cetak ({code or 'tanpa kode'}): {message or 'tanpa pesan'}"

    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    docs = data.get("docContents") or []
    urls = [str(u).strip() for u in docs if isinstance(u, str) and str(u).strip()]
    if not urls:
        err = str(data.get("errorMessage") or "").strip()
        return [], "Dashboard Ginee tidak mengembalikan URL PDF" + (f": {err}" if err else "")
    return urls, ""

