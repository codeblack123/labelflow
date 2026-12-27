# Ginee API Sync (Beta)

Fitur **terisolasi** untuk menarik pesanan dari **Ginee Open API** (endpoint resmi
<https://doc.ginee.com/> → *OMS Order*), memetakan SKU → ID Internal → Nomor Rak,
mengambil label AWB, lalu memecah PDF label menjadi beberapa file berisi
**N resi per file** (default 50) plus satu ZIP.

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

Kredensial boleh ditaruh di `.env` **atau** di file terpisah `.env.ginee` (sudah masuk `.gitignore`,
jadi tidak ikut ter-commit). `routes/ginee_v3_client.py` membaca keduanya otomatis dan hanya
mengambil key berawalan `GINEE_`; `.env.ginee` dibaca terakhir sehingga menang bila keduanya diisi.

```dotenv
# .env.ginee  (tidak ikut git)
GINEE_ACCESS_KEY=xxxxxxxxxxxxxxxx
GINEE_SECRET_KEY=xxxxxxxxxxxxxxxx
```

| Key | Wajib | Default | Keterangan |
| --- | --- | --- | --- |
| `GINEE_ACCESS_KEY` | live | – | Access key Ginee |
| `GINEE_SECRET_KEY` | live | – | Secret key Ginee |
| `GINEE_AUTH_MODE` | tidak | `ginee_hmac_base64` | Mode signature; lihat `/diagnose` |
| `GINEE_COUNTRY` | tidak | `ID` | Header `X-Advai-Country` (`ID`/`CN`/`PH`/`VN`/`TH`/`MY`) |
| `GINEE_BASE_URL` | tidak | `https://api.ginee.com` | Override host API Ginee |
| `GINEE_API_STYLE` | tidak | `doc_v2` | `doc_v2` = endpoint resmi (lihat 2.2); `legacy_v3` = endpoint lama |
| `GINEE_API_VERSION` | tidak | `3.0` | Versi API (hanya dipakai mode legacy) |
| `GINEE_GET_ORDERS_PATH` | tidak | `/openapi/order/v2/list-order` | Path daftar pesanan |
| `GINEE_PRINT_AWB_PATH` / `GINEE_PRINT_FAST_AWB_PATH` | tidak | `/openapi/order/v1/print` | Path cetak label (gaya `legacy_v3` boleh diisi path `printAWB`/`printFastAWB`) |
| `GINEE_PRINT_DOCUMENT_TYPE` | tidak | `LABEL` | `documentType` PrintOrder: `LABEL` / `PACKAGE` |
| `GINEE_LIST_ORDER_EXTRA` / `GINEE_PRINT_ORDER_EXTRA` | tidak | – | JSON object tambahan untuk body request (gaya `doc_v2`) |
| `GINEE_PAGE_SIZE` | tidak | `100` | Order per halaman (`size`, maks 100 di ListOrder) |
| `GINEE_LABEL_CHUNK_SIZE` | tidak | `50` | Order per chunk job label |
| `GINEE_TIMEOUT_SECONDS` | tidak | `60` | Timeout HTTP ke Ginee |
| `GINEE_SUPABASE_URL` / `GINEE_SUPABASE_KEY` | tidak | diambil dari `main.py` | Fallback bila kredensial Supabase main tidak terbaca |
| `GINEE_STATE_SUPABASE_URL` | tidak | – | Supabase VPS untuk **riwayat sinkronisasi** (tabel `ginee_beta_sync_sessions` / `ginee_beta_sync_orders`) |
| `GINEE_STATE_SUPABASE_KEY` | tidak | – | Anon key Supabase VPS yang sama |

Skema signature mengikuti dokumentasi resmi Ginee Open API (<https://doc.ginee.com/> → *Get Started*):

```
signData  = HttpMethod + "$" + RequestUri + "$"        contoh: POST$/openapi/order/v2/list-order$
signature = base64(HMAC_SHA256(key=secretKey, msg=signData))
header    = Authorization: {accessKey}:{signature}  +  X-Advai-Country: ID
```

Header `X-Advai-Date` **tidak** dipakai lagi (dihapus Ginee sejak changelog 2021-01-01);
jika dikirim balasannya justru `Missing request headers Authorization or X-Advai-Date or X-Advai-Country`.

Mode lama (`hmac_sha256_hex`, `hmac_sha256_upper`, `hmac_sha256_base64`, `md5_plain`) hanya tersisa
untuk kebutuhan `/diagnose`, bukan default lagi.

### 2.2 Endpoint resmi Ginee + izin akses (`api_style=doc_v2`)

Dokumentasi resmi (<https://doc.ginee.com/> → *API Reference → OMS Order*) **tidak** mengenal
endpoint `v3` (`getOrders` / `printAWB` / `printFastAWB`). Yang ada dan dipakai kode sekarang:

| Keperluan | Endpoint | Body |
| --- | --- | --- |
| Daftar pesanan (ListOrder) | `POST /openapi/order/v2/list-order` | `size` (≤100), `orderStatus`, `createSince`/`createTo` **atau** `lastUpdateSince`/`lastUpdateTo` (ISO `...Z`, rentang ≤15 hari), `shopIdList`, `orderNumbers`, `channel`, `nextCursor` |
| Cetak label (PrintOrder) | `POST /openapi/order/v1/print` | `orderId` (satu order per request) + `documentType` (`LABEL`/`PACKAGE`) |

Konsekuensi di kode:

* **Paging pakai cursor** — response ListOrder berbentuk
  `{"code":"SUCCESS","data":{"content":[...],"nextCursor":[...]}}`; halaman berikutnya mengirim
  ulang `nextCursor`, dan tidak ada `total` (progres di UI memakai jumlah halaman).
* **Rentang tanggal wajib** — bila filter tanggal kosong, backend memakai
  `lastUpdateSince = now-14 hari` s/d `lastUpdateTo = now`. Rentang lebih dari 15 hari dipotong otomatis.
* **Label diambil per order** — `fetch-labels` memanggil PrintOrder satu per satu untuk order
  dalam chunk, mengumpulkan `data.pdfUrl`; order yang gagal dilewati dan dilaporkan di log job.
* Path lama masih bisa dipakai bila akun memang diberi akses ke sana:
  `GINEE_API_STYLE=legacy_v3` + `GINEE_GET_ORDERS_PATH=/openapi/order/v3/getOrders`.

**Penting — arti dua error Ginee yang mudah tertukar** (keduanya HTTP 200, jadi bukan error HTTP):

| Response | Arti | Yang harus dilakukan |
| --- | --- | --- |
| `{"code":"IAM_FAILED","message":"Akun tidak ditemukan"}` | Access key tidak dikenali | Cek `GINEE_ACCESS_KEY` / `GINEE_SECRET_KEY` (key salah, terhapus, atau key sandbox) |
| `{"code":"IAM_FAILED","message":"Access denied, you have no access to this API"}` | Key **valid** tapi belum punya izin API — muncul untuk **semua** endpoint (termasuk `POST /openapi/shop/v1/list`) | Minta Ginee mengaktifkan akses Open API untuk access key ini (izin Order: ListOrder + PrintOrder). Tidak bisa diperbaiki dari sisi kode/env |

`POST /api/ginee-v3/diagnose` menampilkan `hint` yang membedakan dua kondisi di atas
(27-12-2026: akun operator masih kondisi kedua — key valid, izin API belum aktif).

Mapping SKU dibaca dari tabel Supabase `sku_mappings` (kolom `custom_id, sku, rak, gudang_id`),
difilter `gudang_id` bila diisi, lalu dinormalisasi (huruf besar, tanpa karakter non-alfanumerik).

### 2.1 Riwayat sinkronisasi di Supabase VPS

Sesi Ginee tetap hidup di memori (`_SESSIONS`, TTL 3 jam) supaya cepat, tapi **ringkasannya
ditulis ke Supabase VPS** agar tidak hilang saat backend restart / sesi kedaluwarsa:

```dotenv
# .env.ginee  (tidak ikut git)
GINEE_STATE_SUPABASE_URL=https://<supabase-vps-anda>
GINEE_STATE_SUPABASE_KEY=<anon key VPS>
```

| Tabel | Isi |
| --- | --- |
| `ginee_beta_sync_sessions` | 1 baris per klik **Sinkronkan Pesanan**: `session_id`, `mode`, filter (`status_name`, `date_from`, `date_to`, `gudang_id`), `total_orders`, `reported_total`, `pages_fetched`, `mapped`, `with_rak`, `with_tracking`, `sku_map_size`, `status` (`synced` → `labeled` → `batched`), `batches` (JSON ringkasan batch) |
| `ginee_beta_sync_orders` | 1 baris per pesanan: `order_id`, `order_sn`, `status`, `courier`, `shop_name`, `tracking_number`, `sku`, `internal_id`, `rak`, `qty_total`, `mapped`, `batch_index`, `raw` (objek order asli) |

> Prefix `ginee_beta_` dipakai karena VPS Supabase-nya dipakai bersama project lain yang sudah punya
> tabel `ginee_orders`, `ginee_outbounds`, `ginee_credentials`, `ginee_scan_kirim_history`
> (lihat juga konvensi `gudang5_*` dan `kalindosby_*` di DB yang sama). Nama lama `ginee_sync_*`
> sudah di-rename 27-12-2026; blok **6. MIGRASI NAMA LAMA** di file SQL melakukan rename
> tabel + constraint + index + sequence secara otomatis bila masih ada DB yang memakai nama lama.

Skema + grant + index ada di **`setup_ginee_sync_tables.sql`** (root project) — jalankan **sekali**
(di VPS ini sudah dijalankan 27-12-2026). Tiga cara:

1. **SQL Editor Studio** — tempel isi file → Run.
2. **psql** — `psql "<connection string VPS>" -f setup_ginee_sync_tables.sql`.
3. **Endpoint pg-meta Studio** — dipakai di VPS ini karena Studio-nya hasil `next export`
   (`"nextExport": true` di `__NEXT_DATA__`), sehingga SQL Editor browser tidak bisa
   mengirim query (`/api/pg-meta/...` → 404). Endpoint yang hidup:

   ```
   POST https://<host-vps>/api/platform/pg-meta/default/query
   Basic auth : user dashboard (default self-hosted: supabase / this_password_is_insecure_and_should_be_updated)
   Body       : {"query": "<satu statement SQL>"}       -> 200 [] bila sukses
   ```

   Kirim **satu statement per request** (multi-statement gagal dengan error validasi zod).

Verifikasi cepat dengan anon key: `GET <host-vps>/rest/v1/ginee_beta_sync_sessions?limit=1` → `200 []`
(sebelumnya `404` dengan `"code":"PGRST205"`). Kalau tabel sudah dibuat tapi REST masih 404,
jalankan `notify pgrst, 'reload schema'` agar PostgREST membangun ulang schema cache.

Sifatnya *best-effort*: kalau `GINEE_STATE_SUPABASE_URL/KEY` kosong atau tabel belum dibuat,
job sinkronisasi **tetap sukses** dan hanya menulis peringatan di log
(`Riwayat sesi tidak tersimpan: State store HTTP 404 ...`).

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
| GET | `/history?limit=20` | Daftar sesi sinkronisasi terakhir dari Supabase VPS (butuh state store) |
| GET | `/history/{session_id}` | Detail 1 sesi + seluruh pesanannya dari Supabase VPS |

Hasil batch & ZIP disimpan di `%TEMP%/labelflow_ginee_beta/<session_id>_<acak>`,
sesi/job dibersihkan otomatis setelah 3 jam.

## 4. Uji cepat tanpa UI

```powershell
python -c "import py_compile; py_compile.compile(r'routes/ginee_api_beta.py', doraise=True); py_compile.compile(r'routes/ginee_v3_client.py', doraise=True); print('COMPILE OK')"
python routes/_selftest_ginee_beta.py
```

Self-test memakai mode mock: 130 pesanan → 3 chunk label → 3 file batch (50/50/20 resi, 120 halaman) → ZIP + PDF,
lalu `[9] GET /history` dan `[10] GET /history/{session_id}` (keduanya otomatis dilewati bila state store belum siap).

Kalau state store aktif, self-test **menulis sesi `mode='mock'` ke Supabase VPS** — bersihkan dengan:

```sql
delete from public.ginee_beta_sync_sessions where mode = 'mock';   -- ginee_beta_sync_orders ikut terhapus (ON DELETE CASCADE)
```

atau lewat REST anon: `DELETE <host-vps>/rest/v1/ginee_beta_sync_sessions?mode=eq.mock`.

## 5. Cara mencabut fitur (rollback bersih)

1. Hapus folder `src/features/ginee-api-beta/`.
2. Hapus file `routes/ginee_api_beta.py`, `routes/ginee_v3_client.py`, `routes/_selftest_ginee_beta.py`
   dan baris ekspor terkait di `routes/__init__.py` (bila ada).
3. Hapus blok `try/except` bertanda `[GINEE BETA]` di akhir `main.py` (sekitar baris 11835–11845).
4. Di `src/App.tsx` hapus 6 penanda `gineeApiBeta` / `GineeApiSyncBeta`
   (import `[GINEE-BETA]`, `DEFAULT_MENUS`, tipe union `activeMenu`, daftar `?menu=`,
   daftar menu lebar `max-w-7xl`, cabang render, dan entri `MENU_DEFINITIONS`).
5. Di `src/components/AdminMenuSettings.tsx` hapus baris `{ id: 'gineeApiBeta', ... }`.
6. Hapus baris `GINEE_*` di `.env` dan hapus file `.env.ginee` (opsional).

Sisa id `gineeApiBeta` di tabel Supabase `menu_settings` tidak berbahaya:
menu tersebut diabaikan karena `MENU_DEFINITIONS['gineeApiBeta']` tidak ada.

## 6. Isi folder

| File | Peran |
| --- | --- |
| `index.ts` | Pintu masuk / re-export untuk `App.tsx` |
| `GineeApiSyncBeta.tsx` | Seluruh UI fitur (satu komponen + 3 subkomponen lokal) |
| `gineeBetaApi.ts` | Klien HTTP + `waitForJob` + `absBetaUrl` |
| `types.ts` | Tipe payload backend |

## 7. Deploy ke folder operator (backend lokal)

Backend yang dipakai aplikasi online bukan folder ini, melainkan folder operator
`%USERPROFILE%\Documents\script\shipping-label-customizer` (di PC ini:
`OneDrive\Dokumen\script\shipping-label-customizer`), yang dijalankan lewat `start.bat`.

1. Copy 4 file dari `routes\` ke `<folder operator>\routes\`:
   `__init__.py`, `ginee_api_beta.py`, `ginee_v3_client.py`, `_selftest_ginee_beta.py`.
2. Sisipkan blok `try/except` bertanda `[GINEE BETA]` (13 baris, sama persis dengan yang ada
   di `main.py` folder ini) **sebelum** baris `if __name__ == "__main__":` di `<folder operator>\main.py`.
3. Tidak perlu restart bila backend operator dijalankan dengan `--reload` — uvicorn otomatis
   memuat ulang setelah `main.py` / `routes\*.py` berubah. Verifikasi:
   `GET http://127.0.0.1:8001/api/ginee-v3/status` →
   `{"configured": false, "auth_mode": "ginee_hmac_base64", "base_url": "https://api.ginee.com", ...}`
   (`configured` jadi `true` setelah kredensial diisi).
4. Isi kredensial di `<folder operator>\.env.ginee` (tidak ikut git) atau di `<folder operator>\.env`:

   ```dotenv
   GINEE_ACCESS_KEY=xxxxxxxxxxxxxxxx
   GINEE_SECRET_KEY=xxxxxxxxxxxxxxxx

   # Riwayat sinkronisasi -> Supabase VPS (opsional, tapi disarankan)
   GINEE_STATE_SUPABASE_URL=https://<supabase-vps-anda>
   GINEE_STATE_SUPABASE_KEY=<anon key VPS>
   ```

   `get_config()` membaca ulang `.env` / `.env.ginee` di **setiap request**, jadi kredensial
   langsung terpakai tanpa restart backend.

   Pastikan tabel riwayat sudah ada di Supabase VPS: jalankan `setup_ginee_sync_tables.sql`
   (sekali saja). Cek kesiapan lewat `GET /api/ginee-v3/status` → blok `state_store`
   (`configured: true`) dan `GET /api/ginee-v3/history` → `{"configured": true, "items": [...]}`.

Penting: `update_backend.bat` hanya menyalin `main.py`. Karena `main.py` kini meng-import
paket `routes/`, deploy manual **wajib** menyertakan folder `routes/`; kalau tidak, blok guard
masuk ke `except` dan hanya mencetak
`[GINEE BETA] Fitur opsional dilewati: ...` (server tetap normal, fitur saja yang absen).

Rollback di folder operator: kembalikan `main.py.bak_20261227_ginee` menjadi `main.py`,
lalu hapus folder `<folder operator>\routes\`.
