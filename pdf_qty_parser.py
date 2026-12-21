"""
Parser tabel produk pada label/resi PDF marketplace.

Tujuan modul ini sempit dan sengaja dibuat begitu: mengekstrak pasangan
(SKU, qty) dari tabel produk yang tercetak di label asli. Qty inilah satu
satunya angka yang tidak bisa diregenerasi staf dengan nilai palsu, sehingga
bisa dipakai sebagai pembanding terhadap qty di file Excel.

Modul ini murni PDF dan tidak mengimpor main.py supaya tidak ada circular
import. Semua kegagalan parsing dikembalikan sebagai status, bukan exception,
agar pemanggil bisa memutuskan sendiri mau memblokir atau tidak.

Prinsip keamanan yang dipakai pemanggil:
- Tabel terbaca dan qty Excel lebih besar dari qty PDF -> sinyal fraud, blokir.
- Tabel tidak terbaca -> tidak ada sinyal, jangan blokir (kalau diblokir,
  semua label yang formatnya belum dikenal akan gagal diproses).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import fitz  # PyMuPDF


QTY_HEADER_KEYWORDS = (
    "qty",
    "quantity",
    "jumlah",
    "jml",
    "kuantitas",
    "banyaknya",
)

SKU_HEADER_KEYWORDS = (
    "seller sku",
    "sku",
    "kode produk",
    "kode barang",
    "product code",
    "item code",
    "variasi",
    "variation",
)

PRODUCT_HEADER_MARKERS = (
    "nama produk",
    "product name",
    "nama barang",
    "item name",
)

# Baris yang menandakan tabel produk sudah selesai. Dicek hanya setelah
# minimal satu baris produk terkumpul, supaya kata seperti "RESI" atau
# "ALAMAT" yang muncul di atas tabel tidak langsung menghentikan parsing.
TABLE_STOP_MARKERS = (
    "tanpa video",
    "catatan pembeli",
    "catatan:",
    "subtotal",
    "total",
    "ongkos kirim",
    "ongkir",
    "asuransi",
    "biaya",
    "packing",
    "terima kasih",
    "selamat",
    "penerima",
    "alamat penerima",
    "no. pesanan",
    "nomor order",
    "order id",
    "berat",
    "weight",
)

_ROW_Y_TOLERANCE = 3.0
_QTY_COL_TOLERANCE = 45.0
_MAX_QTY = 9999
_MIN_SKU_LEN = 4

_QTY_TOKEN_RE = re.compile(r"^(\d{1,4})\s*(?:pcs|pc|x|buah|unit|bks)?$", re.IGNORECASE)
_NON_ALNUM_RE = re.compile(r"[\W_]+")


@dataclass
class PageProductTable:
    """Hasil parsing tabel produk untuk satu halaman PDF."""

    page_index: int
    rows: List[Tuple[str, int]] = field(default_factory=list)
    parsed: bool = False
    reason: str = ""

    @property
    def total_qty(self) -> int:
        return sum(qty for _, qty in self.rows)


def normalize_sku(sku) -> str:
    """Samakan normalisasi SKU dengan yang dipakai main.py (huruf+angka saja)."""
    if sku is None:
        return ""
    return _NON_ALNUM_RE.sub("", str(sku).upper())


def _group_words_into_rows(words) -> List[dict]:
    """Kelompokkan word PyMuPDF menjadi baris berdasarkan kedekatan koordinat Y."""
    rows: List[dict] = []
    for word in sorted(words, key=lambda w: (round(w[1], 1), w[0])):
        x0, y0, x1, text = word[0], word[1], word[2], word[4]
        for row in rows:
            if abs(row["y"] - y0) <= _ROW_Y_TOLERANCE:
                row["words"].append((x0, x1, text))
                break
        else:
            rows.append({"y": y0, "words": [(x0, x1, text)]})

    for row in rows:
        row["words"].sort(key=lambda w: w[0])
        row["text"] = " ".join(w[2] for w in row["words"])
    rows.sort(key=lambda r: r["y"])
    return rows


def _x_center(word) -> float:
    return (word[0] + word[1]) / 2.0


def _parse_qty_token(token: str) -> Optional[int]:
    match = _QTY_TOKEN_RE.match(token.strip())
    if not match:
        return None
    value = int(match.group(1))
    if 1 <= value <= _MAX_QTY:
        return value
    return None


def _looks_like_sku(token: str) -> bool:
    text = token.strip()
    if len(text) < _MIN_SKU_LEN:
        return False
    if _parse_qty_token(text) is not None:
        return False
    has_alpha = any(ch.isalpha() for ch in text)
    has_digit = any(ch.isdigit() for ch in text)
    if has_alpha and has_digit:
        return True
    if "-" in text and has_alpha and len(text) >= 6:
        return True
    return False


def _find_header(rows) -> Tuple[Optional[int], Optional[float], Optional[float]]:
    """Cari baris header tabel dan posisi X kolom Qty serta kolom SKU."""
    for index, row in enumerate(rows):
        qty_x: Optional[float] = None
        sku_x: Optional[float] = None
        for word in row["words"]:
            word_low = word[2].lower()
            if qty_x is None and any(key in word_low for key in QTY_HEADER_KEYWORDS):
                qty_x = _x_center(word)
            if sku_x is None and any(key in word_low for key in SKU_HEADER_KEYWORDS):
                sku_x = _x_center(word)
        if qty_x is not None:
            return index, qty_x, sku_x
    return None, None, None


def _pick_qty(row, qty_x: Optional[float]) -> Optional[int]:
    """Ambil nilai qty pada baris, diprioritaskan dari kolom Qty bila diketahui."""
    best: Optional[int] = None
    best_distance: Optional[float] = None
    for word in row["words"]:
        value = _parse_qty_token(word[2])
        if value is None:
            continue
        if qty_x is None:
            # Tanpa info kolom, ambil angka paling kanan (kolom No ada di kiri).
            best = value
            continue
        distance = abs(_x_center(word) - qty_x)
        if distance <= _QTY_COL_TOLERANCE and (best_distance is None or distance < best_distance):
            best = value
            best_distance = distance
    return best


def _pick_sku(row, sku_x: Optional[float]) -> Optional[str]:
    """Ambil token SKU pada baris, diprioritaskan dari kolom SKU bila diketahui."""
    candidates = [word for word in row["words"] if _looks_like_sku(word[2])]
    if not candidates:
        return None
    if sku_x is not None:
        candidates.sort(key=lambda word: abs(_x_center(word) - sku_x))
        return candidates[0][2]
    candidates.sort(key=lambda word: len(word[2]), reverse=True)
    return candidates[0][2]


def parse_product_table(page) -> PageProductTable:
    """Parse tabel produk pada satu halaman PDF."""
    result = PageProductTable(page_index=getattr(page, "number", 0))

    try:
        words = page.get_text("words")
    except Exception as exc:  # noqa: BLE001 - kegagalan PDF tidak boleh mematikan proses
        result.reason = f"text_extract_error: {exc}"
        return result

    if not words:
        result.reason = "no_text_layer"
        return result

    rows = _group_words_into_rows(words)
    header_index, qty_x, sku_x = _find_header(rows)

    has_product_marker = any(
        any(marker in row["text"].lower() for marker in PRODUCT_HEADER_MARKERS)
        for row in rows
    )
    if header_index is None and not has_product_marker:
        result.reason = "no_product_table_header"
        return result

    start = (header_index + 1) if header_index is not None else 0

    raw_rows: List[Tuple[Optional[int], Optional[str]]] = []
    for row in rows[start:]:
        row_low = row["text"].lower()
        if raw_rows and any(marker in row_low for marker in TABLE_STOP_MARKERS):
            break
        raw_rows.append((_pick_qty(row, qty_x), _pick_sku(row, sku_x)))

    collected: List[Tuple[str, int]] = []
    for index, (qty, sku) in enumerate(raw_rows):
        if qty is None:
            continue
        if sku is None:
            # Nama produk sering wrap ke baris berikutnya, dan SKU ikut di sana.
            for lookahead in range(index + 1, min(index + 3, len(raw_rows))):
                next_qty, next_sku = raw_rows[lookahead]
                if next_qty is not None:
                    break
                if next_sku:
                    sku = next_sku
                    break
        collected.append((sku or "", qty))

    if not collected:
        result.reason = "no_product_rows"
        return result

    result.rows = collected
    result.parsed = True
    result.reason = "ok"
    return result


def parse_pdf_product_tables(doc) -> Dict[int, PageProductTable]:
    """Parse seluruh halaman dokumen PDF, dikembalikan per index halaman."""
    tables: Dict[int, PageProductTable] = {}
    for page_index in range(len(doc)):
        tables[page_index] = parse_product_table(doc[page_index])
    return tables


def sku_qty_map(table: PageProductTable) -> Dict[str, int]:
    """Ubah hasil parsing menjadi peta SKU ternormalisasi ke total qty."""
    merged: Dict[str, int] = {}
    for sku, qty in table.rows:
        key = normalize_sku(sku)
        if not key:
            continue
        merged[key] = merged.get(key, 0) + qty
    return merged


__all__ = [
    "PageProductTable",
    "normalize_sku",
    "parse_product_table",
    "parse_pdf_product_tables",
    "sku_qty_map",
]
