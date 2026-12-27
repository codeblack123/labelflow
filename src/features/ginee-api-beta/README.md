# Ginee API Sync (Beta)

Fitur **terisolasi** untuk menarik pesanan dari Ginee Open API V3, memetakan
SKU → ID Internal → Nomor Rak, mengambil label AWB, lalu memecah PDF label
menjadi beberapa file berisi **N resi per file** (default 50) plus satu ZIP.

Menu: **Ginee API Sync (Beta)** (`?menu=gineeApiBeta`).

---

## 1. Alur pakai (UI)

1. **Status koneksi** — `GET /api/ginee-v3/status` (kredensial terpasang / belum, mode signature, base URL).
2. **Filter** — status pesanan (default `READY_TO_SHIP`), tanggal dari/sampai, ID gudang (opsional), maks. pesanan (live), jumlah pesanan (mock), resi per file batch, order per chunk label.
3. **Sumber data** — `Ginee Live` (butuh kredensial) atau `Simulasi (Mock)` (tanpa kredensial, pipeline sama).
4. **Sinkronkan Pesanan** → job `sync-orders` → tabel pesanan (Order SN, Resi, Kurir, SKU, Qty, ID Internal, Nomor Rak, status mapping).
5. Pilih/centang pesanan (cari, filter mapping, pilih semua yang tampil).
6. **Ambil Label AWB** → job `fetch-labels` (opsional di mode mock).
7. **Proses & Buat Batch** → job `process-batches` → kartu per batch (preview inline + download) dan tombol **Download ALL (ZIP)**.

Urutan resi di dalam batch mengikuti **Zona/Nomor Rak** (natural sort), lalu ID Internal, lalu Order SN.
Batch kosong (pesanan tanpa halaman label) dilaporkan di panel “tidak mendapat halaman label”.

## 2. Konfigurasi `.env` (backend)

| Key | Wajib | Default | Keterangan |
| --- | --- | --- | --- |
| `GINEE_ACCESS_KEY` | live | – | Access key Ginee |
| `GINEE_SECRET_KEY` | live | – | Secret key Ginee |
| `GINEE_AUTH_MODE` | tidak | `hmac_sha256_hex` | Mode signature; lihat `/diagnose` |
| `GINEE_BASE_URL` | tidak | lihat `routes/ginee_v3_client.py` | Override host API Ginee |
| `GINEE_API_VERSION` | tidak | `v3` | Versi path API |
| `GINEE_GET_ORDERS_PATH` / `GINEE_PRINT_AWB_PATH` / `GINEE_PRINT_FAST_AWB_PATH` | tidak | sesuai client | Override path endpoint |
| `GINEE_PAGE_SIZE` | tidak | `100` | Jumlah order per halaman GetOrders |
| `GINEE_LABEL_CHUNK_SIZE` | tidak | `50` | Order per panggilan PrintFastAWB |
| `GINEE_TIMEOUT_SECONDS` | tidak | `60` | Timeout HTTP ke Ginee |
| `GINEE_SUPABASE_URL` / `GINEE_SUPABASE_KEY` | tidak | diambil dari `main.py` | Fallback bila kredensial Supabase main tidak terbaca |

Mapping SKU dibaca dari tabel Supabase `sku_mappings` (kolom `custom_id, sku, rak, gudang_id`),
difilter `gudang_id` bila diisi, lalu dinormalisasi (huruf besar, tanpa karakter non-alfanumerik).

## 3. Endpoint backend (`routes/ginee_api_beta.py`, prefix `/api/ginee-v3`)

| Method | Path | Fungsi |
| --- | --- | --- |
| GET | `/status` | Status konfigurasi (tanpa membocorkan secret) |
| POST | `/diagnose` | Uji semua mode signature, sarankan `GINEE_AUTH_MODE` |
| POST | `/sync-orders` | Mulai job tarik pesanan → `{ job_id }` |
| POST | `/fetch-labels` | Mulai job ambil PDF label per chunk → `{ job_id }` |
| POST | `/process-batches` | Mulai job potong PDF jadi N resi/file + ZIP → `{ job_id }` |
| GET | `/jobs/{job_id}` | Polling status/progress/log/hasil |
| GET | `/batches/{session_id}/zip` | Unduh ZIP semua batch |
| GET | `/batches/{session_id}/{batch_index}` | Unduh PDF batch (`?inline=1` untuk preview) |

Hasil batch & ZIP disimpan di `%TEMP%/labelflow_ginee_beta/<session_id>_<acak>`,
sesi/job dibersihkan otomatis setelah 3 jam.

## 4. Uji cepat tanpa UI

```powershell
python -c "import py_compile; py_compile.compile(r'routes/ginee_api_beta.py', doraise=True); py_compile.compile(r'routes/ginee_v3_client.py', doraise=True); print('COMPILE OK')"
python routes/_selftest_ginee_beta.py
```

Self-test memakai mode mock: 130 pesanan → 3 chunk label → 3 file batch (50/50/20 resi, 120 halaman) → ZIP + PDF.

## 5. Cara mencabut fitur (rollback bersih)

1. Hapus folder `src/features/ginee-api-beta/`.
2. Hapus file `routes/ginee_api_beta.py`, `routes/ginee_v3_client.py`, `routes/_selftest_ginee_beta.py`
   dan baris ekspor terkait di `routes/__init__.py` (bila ada).
3. Hapus blok `try/except` bertanda `[GINEE BETA]` di akhir `main.py` (sekitar baris 11835–11845).
4. Di `src/App.tsx` hapus 6 penanda `gineeApiBeta` / `GineeApiSyncBeta`
   (import `[GINEE-BETA]`, `DEFAULT_MENUS`, tipe union `activeMenu`, daftar `?menu=`,
   daftar menu lebar `max-w-7xl`, cabang render, dan entri `MENU_DEFINITIONS`).
5. Di `src/components/AdminMenuSettings.tsx` hapus baris `{ id: 'gineeApiBeta', ... }`.
6. Hapus baris `GINEE_*` di `.env` (opsional).

Sisa id `gineeApiBeta` di tabel Supabase `menu_settings` tidak berbahaya:
menu tersebut diabaikan karena `MENU_DEFINITIONS['gineeApiBeta']` tidak ada.

## 6. Isi folder

| File | Peran |
| --- | --- |
| `index.ts` | Pintu masuk / re-export untuk `App.tsx` |
| `GineeApiSyncBeta.tsx` | Seluruh UI fitur (satu komponen + 3 subkomponen lokal) |
| `gineeBetaApi.ts` | Klien HTTP + `waitForJob` + `absBetaUrl` |
| `types.ts` | Tipe payload backend |
