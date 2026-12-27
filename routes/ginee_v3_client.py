"""
Ginee Open API V3 client (MODUL TERISOLASI).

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

Skema signature & nama path endpoint bisa dioverride lewat .env tanpa
menyentuh kode, dan endpoint POST /api/ginee-v3/diagnose bisa dipakai
untuk menguji mode signature satu per satu.
"""

from __future__ import annotations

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
DEFAULT_GET_ORDERS_PATH = "/openapi/order/v3/getOrders"
DEFAULT_PRINT_AWB_PATH = "/openapi/order/v3/printAWB"
DEFAULT_PRINT_FAST_AWB_PATH = "/openapi/order/v3/printFastAWB"
DEFAULT_API_VERSION = "3.0"
DEFAULT_AUTH_MODE = "ginee_hmac_base64"
DEFAULT_COUNTRY = "ID"  # X-Advai-Country: ID / CN / PH / VN / TH / MY

# Mode signature yang didukung (bisa dipilih lewat GINEE_AUTH_MODE,
# atau diuji otomatis lewat endpoint /api/ginee-v3/diagnose).
AUTH_MODES = (
    # Skema RESMI Ginee Open API (doc.ginee.com -> Get Started):
    #   signData  = HttpMethod + "$" + RequestUri + "$"
    #               contoh: POST$/openapi/order/v3/getOrders$
    #   signature = base64(HMAC_SHA256(secretKey, signData))
    #   header    = Authorization: {accessKey}:{signature}
    #               X-Advai-Country: ID
    "ginee_hmac_base64",
    "hmac_sha256_hex",     # legacy: HMAC-SHA256(secretKey, accessKey + timestamp + body) -> hex lowercase
    "hmac_sha256_upper",   # sama seperti di atas, tapi hex UPPERCASE
    "hmac_sha256_base64",  # sama seperti di atas, tapi base64
    "md5_plain",           # MD5(accessKey + secretKey + timestamp) -> hex lowercase
)

# Nama key parameter request GetOrders V3. Bisa dioverride total lewat
# env GINEE_ORDER_PARAM_KEYS (JSON object dengan nama key yang sama).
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


def get_config() -> Dict[str, Any]:
    load_local_env()
    auth_mode = (os.getenv("GINEE_AUTH_MODE") or DEFAULT_AUTH_MODE).strip().lower()
    if auth_mode not in AUTH_MODES:
        auth_mode = DEFAULT_AUTH_MODE

    param_keys = dict(DEFAULT_ORDER_PARAM_KEYS)
    param_keys.update(_env_json("GINEE_ORDER_PARAM_KEYS"))

    return {
        "access_key": (os.getenv("GINEE_ACCESS_KEY") or "").strip(),
        "secret_key": (os.getenv("GINEE_SECRET_KEY") or "").strip(),
        "base_url": (os.getenv("GINEE_BASE_URL") or DEFAULT_BASE_URL).strip().rstrip("/"),
        "country": (os.getenv("GINEE_COUNTRY") or DEFAULT_COUNTRY).strip().upper(),
        "auth_mode": auth_mode,
        "api_version": (os.getenv("GINEE_API_VERSION") or DEFAULT_API_VERSION).strip(),
        "signature_header": (os.getenv("GINEE_SIGNATURE_HEADER") or "signature").strip(),
        "timestamp_unit": (os.getenv("GINEE_TIMESTAMP_UNIT") or "ms").strip().lower(),
        "get_orders_path": (os.getenv("GINEE_GET_ORDERS_PATH") or DEFAULT_GET_ORDERS_PATH).strip(),
        "print_awb_path": (os.getenv("GINEE_PRINT_AWB_PATH") or DEFAULT_PRINT_AWB_PATH).strip(),
        "print_fast_awb_path": (
            os.getenv("GINEE_PRINT_FAST_AWB_PATH") or DEFAULT_PRINT_FAST_AWB_PATH
        ).strip(),
        "order_param_keys": param_keys,
        "get_orders_extra": _env_json("GINEE_GET_ORDERS_EXTRA"),
        "print_awb_extra": _env_json("GINEE_PRINT_AWB_EXTRA"),
        "extra_headers": _env_json("GINEE_EXTRA_HEADERS"),
        "timeout": float(os.getenv("GINEE_TIMEOUT_SECONDS") or 60),
        "page_size": int(os.getenv("GINEE_PAGE_SIZE") or 100),
        "label_chunk_size": int(os.getenv("GINEE_LABEL_CHUNK_SIZE") or 50),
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
    """signData resmi Ginee: `POST$/openapi/order/v3/getOrders$`."""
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
        response = await client.request(
            method.upper(),
            url,
            content=body_str.encode("utf-8"),
            headers=headers,
        )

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
    """Ambil (list_order_mentah, total) dari response GetOrders V3."""
    orders = _find_list_of_dicts(payload) or []
    total = _find_int(payload, _TOTAL_KEYS)
    return orders, total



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


def normalize_order(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Menyeragamkan field order Ginee menjadi bentuk bersih yang dipakai UI."""
    order_id = _pick(raw, [
        "orderId", "order_id", "id", "orderNo", "orderSn",
    ]) or ""
    order_sn = _pick(raw, [
        "orderSn", "order_sn", "orderNumber", "channelOrderNo", "channelOrderId",
        "externalOrderId", "orderNo", "orderCode",
    ]) or order_id
    tracking = _pick(raw, [
        "trackingNumber", "trackingNo", "awbNumber", "awbNo", "awb",
        "lastMileTrackingNumber", "shippingTrackingNumber",
        "shipment.trackingNumber", "logistics.trackingNumber",
        "package.trackingNumber",
    ]) or ""
    courier = _pick(raw, [
        "courierName", "courier", "logisticsName", "logisticsProvider",
        "expressCompany", "shippingCarrier", "carrierName", "carrier",
        "shipment.courierName", "logistics.courierName", "channelLogisticsName",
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

    return {
        "orderId": str(order_id),
        "orderSn": str(order_sn),
        "trackingNumber": str(tracking),      # diisi dari teks label jika kosong
        "courier": str(courier),
        "shopName": str(shop_name),
        "status": str(status),
        "note": str(note),
        "items": _normalize_items(raw),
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

