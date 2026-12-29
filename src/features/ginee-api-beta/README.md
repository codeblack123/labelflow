# Ginee API Sync (Beta)

Fitur **terisolasi** untuk menarik pesanan dari **Ginee Open API** (endpoint resmi
<https://doc.ginee.com/> → *OMS Order*), memetakan SKU → ID Internal → Nomor Rak,
mengambil label AWB, lalu memecah PDF label menjadi beberapa file berisi
**N resi per file** (default 50) plus satu ZIP.

Menu: **Ginee API Sync (Beta)** (`?menu=gineeApiBeta`).

---

## 1. Alur pakai (UI)

**Gerbang PIN.** Halaman ini terkunci PIN — sama seperti menu **Admin**: PIN dicocokkan ke tabel
Supabase `app_pins` (role `admin`), bila gagal → fallback `POST /admin/verify-pin` di backend
(nilai PIN-nya tidak ditulis di frontend). Sesi login disimpan di `sessionStorage`
(`ginee_beta_auth`, `ginee_beta_login_time`) dan berlaku **6 jam**; tombol **Kunci halaman** ada di
kanan atas. Selama terkunci, halaman Ginee tidak dirender sehingga tidak ada panggilan API Ginee.
Implementasi: `GineeBetaPinGate.tsx` + `GineeApiSyncBetaGated.tsx` (default export `index.ts`).

1. **Status koneksi** — `GET /api/ginee-v3/status` (kredensial terpasang / belum, mode signature, base URL).
2. **Filter** — status pesanan (default `READY_TO_SHIP`), tanggal dari/sampai, ID gudang (opsional), maks. pesanan (live), jumlah pesanan (mock), resi per file batch, order per chunk label.
3. **Sumber data** — `Ginee Live` (butuh kredensial) atau `Simulasi (Mock)` (tanpa kredensial, pipeline sama).
4. **Sinkronkan Pesanan** → job `sync-orders` → tabel pesanan (Order SN, Resi, Kurir, SKU, Qty, ID Internal, Nomor Rak, status mapping).
5. **Cari & Ambil Label dari Daftar No. Pesanan / No. Resi** → job `lookup-orders`
   (lihat 2.3): tempel **No. Pesanan marketplace** dan/atau **No. Resi (AWB)** — satuan atau massal
   (mis. 50 nomor, satu per baris atau dipisah koma/spasi) **atau** klik **Import Excel Batch**
   (lihat 2.3.2): tiap sheet bernama `Batch N (...)` dibaca kolom A mulai baris 2 menjadi satu batch.
   Nilai **Batas waktu cari (dtk)** (default 90) membatasi lama pencarian live (lihat 2.3.1).
   Tabel hasil menampilkan status Ginee (mis. `READY_TO_SHIP`) + badge **Sudah dicetak / Belum
   dicetak** + kolom **Batch** (bila dari Excel), nomor yang tidak ditemukan dilaporkan terpisah dari
   nomor yang **belum terverifikasi**. Bila opsi *"Langsung ambil label PDF setelah ketemu"*
   dicentang, job ini sekaligus mencetak label dan membuat batch PDF + ZIP. Hasilnya membuat sesi
   baru, jadi tombol **Ambil Label AWB** / **Proses & Buat Batch** tetap bisa dipakai seperti biasa.
6. Pilih/centang pesanan (cari, filter mapping, pilih semua yang tampil).
7. **Ambil Label AWB** → job `fetch-labels` (opsional di mode mock). Order ber-channel `SHOPEE*`
   otomatis dialihkan ke sesi dashboard Ginee (bila `GINEE_DASHBOARD_TOKEN` diset), channel lain
   lewat Open API — lihat 2.6.
8. **Cetak Label Shopee (Dashboard)** → job `dashboard-labels`: cetak khusus order Shopee lewat sesi
   login dashboard Ginee (token `GINEE_DASHBOARD_TOKEN`), ribuan order sekaligus (lihat 2.6).
9. **Upload PDF Label Manual** (cadangan): bila token dashboard belum diset/kedaluwarsa atau label
   dicetak dari luar — cetak labelnya dari dashboard Ginee, simpan PDF, lalu upload di sini; halaman
   dicocokkan otomatis ke pesanan sesi (lihat 2.5).
10. **Proses & Buat Batch** → job `process-batches` → kartu per batch (preview inline + download) dan tombol **Download ALL (ZIP)**.

Urutan resi di dalam batch mengikuti **Zona/Nomor Rak** (natural sort), lalu ID Internal, lalu Order SN.
**Kecuali bila pencarian memakai import Excel** (2.3.2): file PDF dibuat per batch sesuai sheet Excel
(urutan resi mengikuti urutan nomor di kolom A) dan isian **Resi per File Batch** diabaikan — jumlah
resi per batch bebas, tidak harus 50. Ringkasan batch hasil job memuat `batch_mode` (`"excel"` / `"size"`).
Batch kosong (pesanan tanpa halaman label) dilaporkan di panel “tidak mendapat halaman label” —
lengkap dengan **alasan dari Ginee** per nomor (mis. template cetak shop masih *Custom Template*)
dan saran perbaikan (`missing_label_hint`).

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
| `GINEE_API_STYLE` | tidak | `oms_v3` | `oms_v3` = endpoint di daftar izin akun (lihat 2.2); `doc_v2` = doc.ginee.com; `legacy_v3` = endpoint lama |
| `GINEE_API_VERSION` | tidak | `3.0` | Versi API (hanya dipakai mode legacy) |
| `GINEE_GET_ORDERS_PATH` | tidak | `/openapi/v3/oms/order/list` | Path daftar pesanan (GetOrders V3) |
| `GINEE_BATCH_GET_PATH` | tidak | `/openapi/v3/oms/order/item/batch-get` | Path detail pesanan (GetOrder V3: SKU + nomor resi) |
| `GINEE_PRINT_AWB_PATH` | tidak | `/openapi/v3/oms/order/print` | Path cetak label (PrintAWB V3, 1 orderId/request) |
| `GINEE_PRINT_FAST_AWB_PATH` | tidak | `/openapi/v3/oms/order/fast-print` | Path cetak cepat (PrintFastAWB V3, fallback PrintAWB) |
| `GINEE_PRINT_DOCUMENT_TYPE` | tidak | `LABEL` | `documentType` PrintAWB: `LABEL` / `PACKAGE` |
| `GINEE_PRINT_FAST_DOCUMENT_TYPE` | tidak | `SHIPPING_LABEL` | `documentType` PrintFastAWB — Ginee hanya menerima `SHIPPING_LABEL` |
| `GINEE_LIST_ORDER_EXTRA` / `GINEE_PRINT_ORDER_EXTRA` / `GINEE_BATCH_GET_EXTRA` | tidak | – | JSON object tambahan untuk body request |
| `GINEE_PAGE_SIZE` | tidak | `100` | Order per halaman (`size`, maks 100 di GetOrders V3 & ListOrder v2) |
| `GINEE_BATCH_GET_CHUNK` | tidak | `100` | Jumlah `orderIds` per panggilan batch-get (maks 100) |
| `GINEE_LABEL_CHUNK_SIZE` | tidak | `50` | Order per chunk job label |
| `GINEE_PRINT_CONCURRENCY` | tidak | `4` | Order yang dicetak **paralel** saat job label (maks 8). QPS tetap dijaga `_RateGate` (PrintFastAWB 20 / PrintAWB 5) — lihat 2.2 |
| `GINEE_DASHBOARD_TOKEN` | untuk Shopee | – | Token sesi dashboard Ginee (`authorization: Bearer ...` dari request `order-print` di erp.ginee.com). Dipakai job `dashboard-labels` — lihat 2.6 |
| `GINEE_DASHBOARD_BASE_URL` | tidak | `https://erp.ginee.com` | Host dashboard Ginee |
| `GINEE_DASHBOARD_PRINT_PATH` | tidak | `/saas/order-print/create` | Path cetak label internal dashboard |
| `GINEE_DASHBOARD_CHUNK_SIZE` | tidak | `500` | Order per panggilan cetak dashboard (maks 1000; 1.400 kena 504 di Ginee) |
| `GINEE_TIMEOUT_SECONDS` | tidak | `60` | Timeout HTTP ke Ginee |
| `GINEE_SUPABASE_URL` / `GINEE_SUPABASE_KEY` | tidak | diambil dari `main.py` | Fallback bila kredensial Supabase main tidak terbaca |
| `GINEE_STATE_SUPABASE_URL` | tidak | – | Supabase VPS untuk **riwayat sinkronisasi** (tabel `ginee_beta_sync_sessions` / `ginee_beta_sync_orders`) |
| `GINEE_STATE_SUPABASE_KEY` | tidak | – | Anon key Supabase VPS yang sama |
| `GINEE_INDEX_ENABLED` | tidak | `1` | `0` = matikan worker index pesanan (lookup kembali menyisir penuh) |
| `GINEE_INDEX_PATH` | tidak | `<root>/data/ginee_index.sqlite` | Lokasi file index SQLite (cache, boleh dihapus) |
| `GINEE_INDEX_FAST_SECONDS` | tidak | `120` | Interval sisiran incremental (`READY_TO_SHIP` + `PENDING_PAYMENT`) |
| `GINEE_INDEX_FULL_SECONDS` | tidak | `900` | Interval sisiran penuh (`READY_TO_SHIP` + `PAID` + `PENDING_PAYMENT`) |
| `GINEE_INDEX_WINDOW_HOURS` | tidak | `30` | Jendela `createSince` yang dipantau index |
| `GINEE_INDEX_MAX_ORDERS` | tidak | `12000` | Batas pesanan per sisiran (harus lebih besar dari jumlah status di jendela) |
| `GINEE_INDEX_ENRICH_MAX` | tidak | `600` | Batas batch-get untuk status selain `READY_TO_SHIP` per putaran |
| `GINEE_INDEX_RETENTION_DAYS` | tidak | `5` | Lama baris non-aktif disimpan sebelum dihapus |

Skema signature mengikuti dokumentasi resmi Ginee Open API (<https://doc.ginee.com/> → *Get Started*):

```
signData  = HttpMethod + "$" + RequestUri + "$"        contoh: POST$/openapi/v3/oms/order/list$
signature = base64(HMAC_SHA256(key=secretKey, msg=signData))
header    = Authorization: {accessKey}:{signature}  +  X-Advai-Country: ID
```

Header `X-Advai-Date` **tidak** dipakai lagi (dihapus Ginee sejak changelog 2021-01-01);
jika dikirim balasannya justru `Missing request headers Authorization or X-Advai-Date or X-Advai-Country`.

Mode lama (`hmac_sha256_hex`, `hmac_sha256_upper`, `hmac_sha256_base64`, `md5_plain`) hanya tersisa
untuk kebutuhan `/diagnose`, bukan default lagi.

### 2.2 Endpoint Ginee yang dipakai (`api_style=oms_v3`) + izin akses

Acuan gaya `oms_v3` adalah **daftar izin API di dashboard Ginee** (Open Platform → modul
"Ginee OMS / Manajemen Pesanan"). Endpoint di daftar itu semuanya memakai prefix
`/openapi/v3/oms/...` — ini yang benar-benar diizinkan untuk access key operator
(baris "Waktu Otorisasi" berisi 07-11-2024 untuk 21 endpoint OMS).

| Keperluan | Endpoint | Body (teruji langsung ke `api.ginee.com`) |
| --- | --- | --- |
| Daftar pesanan (GetOrders V3) | `POST /openapi/v3/oms/order/list` | `createSince` + `createTo` (**wajib**, ISO `...Z` atau epoch detik), `size` (maks 100), `orderStatus`, `nextCursor` (string `"epochMs#orderId"`) |
| Detail pesanan (GetOrder V3) | `POST /openapi/v3/oms/order/item/batch-get` | `orderIds` (array, teruji 100 id sekaligus) → `items[].sku`/`masterSku`, `logisticsInfos[].logisticsTrackingNumber`, `logisticsInfos[].logisticsProviderName` |
| Cetak label (PrintAWB V3) | `POST /openapi/v3/oms/order/print` | `orderId` (1 order per request) + `documentType` (`LABEL`/`PACKAGE`) → `data.pdfUrl` |
| Cetak cepat (PrintFastAWB V3) | `POST /openapi/v3/oms/order/fast-print` | `orderId` + `documentType` = **`SHIPPING_LABEL`** (nilai lain ditolak) → `data.pdfUrl` |
| Info dokumen cetak (GetPrintDocInfo V3) | `GET /openapi/v3/oms/order/print-document/get?orderId=..&documentType=..` | Hanya sort code / nomor resi — **tidak** berisi PDF |

Temuan penting saat uji live (27-12-2026):

* Prefix tanpa `v3` → `HTTP 404 - Not Found`. Jadi `/openapi/oms/order/list` **bukan** path
  yang ada; yang benar `/openapi/v3/oms/order/list`.
* `pageSize` **diabaikan** GetOrders V3; ukuran halaman diatur `size` (maks 100; `size=200`
  dibalas `PARAMETER_ERROR`). Filter yang tidak dikenal juga diabaikan tanpa error.
* `createSince`/`createTo` wajib: tanpa itu dibalas
  `PARAMETER_ERROR:Invalid_time.Please add the time range condition.` Rentang >15 hari dipotong
  otomatis oleh backend.
* Response `list` **tidak** memuat SKU maupun nomor resi dan **tidak** ada `total` →
  job `sync-orders` melakukan dua tahap: list (cursor) lalu `batch-get` per 100 orderId.
  Progres di UI memakai jumlah halaman/panggilan.
* QPS dari daftar izin: GetOrders 5, GetOrder (batch-get) 5, PrintAWB 5, PrintFastAWB 20.
  Panggilan list/batch-get tetap berurutan dengan jeda ±0,25 detik; laju **cetak label** dijaga
  `_RateGate` (PrintFastAWB 20 QPS, PrintAWB 5 QPS). Kalau muncul `SERVICE_BUSY`, ulangi
  beberapa detik lagi.
* `fetch-labels` mencoba **PrintFastAWB V3** dulu (QPS 20, `documentType` `SHIPPING_LABEL`),
  lalu **PrintAWB V3** sebagai fallback. Urutan ini dipilih dari hasil uji live: PrintAWB V3
  membalas `BUSINESS_ERROR` dengan `message: null` untuk order yang justru sukses di
  PrintFastAWB V3 (`data.pdfUrl` → PDF 67 KB terunduh, label 2 halaman cocok resi `JY2721808650`).
* **Kenapa cetak label lama (dan sekarang dipercepat):** PrintFastAWB hanya menerima **1
  `orderId`/request** dan tiap panggilan ±0,9 dtk. Dulu order dicetak berurutan dengan jeda
  0,25 dtk → log live 29-12-2026: 50 order ≈ 46–48 dtk/chunk, 1.765 order (23 chunk Open API +
  2 chunk dashboard) ± **18 menit** hanya untuk tahap ini (chunk 3/23 sudah di 83%).
  Sekarang `print_concurrency` order dicetak **paralel** (default 4, maks 8 lewat
  `GINEE_PRINT_CONCURRENCY`) → ±4x lebih cepat (±4–5 menit), urutan `urls`/`labeled` tetap
  ikut urutan order, dan QPS tidak dilanggar karena tiap panggilan lewat `_RateGate`.
  Bonus: unduhan PDF di `process-batches` kini paralel 6 URL dengan satu koneksi keep-alive
  (`_download_pdfs`), bukan 1 koneksi baru per URL seperti sebelumnya.

> **Batasan per shop (sisi dashboard Ginee, bukan kode):**
> sebagian shop membalas `BUSINESS_ERROR: PARAMETER_ERROR:Printing does not support custom
> templates. Please switch to the channel template` → template cetak shop itu masih
> *Custom Template*, sedangkan cetak lewat API hanya mendukung **template channel**
> (Ginee → Pengaturan → Template Cetak). Kondisi 27-12-2026: order dari shop TikTok tertentu
> **sudah berhasil** dapat `pdfUrl`, order dari shop lain (Shopee SPX/SiCepat & satu shop TikTok)
> masih kena error ini. Jadi perbaiki per shop, lalu ulangi "Ambil Label AWB".
> `sync-orders` (data + SKU + rak + nomor resi) jalan untuk semua shop.

### 2.3 Cari berdasarkan No. Pesanan / No. Resi (job `lookup-orders`)

Hasil uji live 27-12-2026: `POST /openapi/v3/oms/order/list` **tidak** punya filter No. Pesanan
maupun No. Resi — `orderSn`, `orderSnList`, `orderIds`, `orderIdList`, `searchText`, `keyword`,
`trackingNumber`, `logisticsTrackingNumber`, `trackingNoList` semuanya diabaikan (response tetap
berisi pesanan acak sesuai urutan waktu). Yang dihormati hanya `createSince`/`createTo` dan
`orderStatus`. Karena itu job `lookup-orders` bekerja dengan **menyisir jendela tanggal lalu
mencocokkan lokal**:

| Tahap | Sumber | Field yang dipakai |
| --- | --- | --- |
| 1. Sisir daftar | `POST /openapi/v3/oms/order/list` (`enrich=False`, tanpa batch-get) | `orderId`, `externalOrderSn` (No. Pesanan marketplace), `orderStatus` |
| 2. Cocokkan | – | No. Pesanan marketplace (`externalOrderSn`) / Order ID Ginee (`SO...`) |
| 3. Masih ada yang belum ketemu | `POST /openapi/v3/oms/order/item/batch-get` untuk **semua** pesanan tersisir | `logisticsInfos[].logisticsTrackingNumber` (No. Resi/AWB), `logisticsInfos[].packageId` (No. Paket `OFG...`) |
| 4. Sudah ketemu dari daftar | `batch-get` **hanya** untuk order yang ketemu | SKU, No. Resi, `printInfo.labelPrintStatus` (`PRINTED`/`NOT_PRINTED`) + `printInfo.labelPrintTime` |

* Kolom **"Label telah dicetak / belum dicetak"** di Ginee = `printInfo.labelPrintStatus` dari
  `batch-get` (`PRINTED` → badge *Sudah dicetak*, `NOT_PRINTED` → *Belum dicetak*).
  `normalize_order` kini juga mengisi `labelPrintStatus`, `labelPrintTime`, `channel`,
  `externalOrderSn`, `packageId` untuk semua order.
* **Nilai `orderStatus` yang benar-benar ada di Ginee** (hasil sisir `ALL` 27-12-2026: 6.367
  pesanan): `SHIPPING` 3.970, `PAID` 1.536, `CANCELLED` 494, `PENDING_PAYMENT` 252,
  `READY_TO_SHIP` 115 (turun dari 344 pada sore hari karena pesanan berjalan ke `SHIPPING`).
  `SHIPPED`/`DELIVERED` bukan nilai yang dikenali → 0 pesanan. Dropdown UI memakai daftar ini.
* **Urutan daftar = terlama dulu** (`createAt` menaik), jadi bila penyisiran berhenti di
  `max_orders` berarti pesanan **paling baru** yang belum tersisir. Default `max_orders` 7.000
  (UI & backend) supaya satu hari `ALL` (±6.400) tetap tercakup; `ALL` satu hari penuh ≈ 64
  halaman ≈ 65 dtk, sedangkan `READY_TO_SHIP` ±100–350 pesanan → 1–4 halaman ≈ 5–10 dtk.
* **Fallback otomatis ke `ALL`**: bila filter status ≠ `ALL` dan masih ada nomor yang belum
  ketemu (setelah cocok No. Pesanan/Order ID), job otomatis menyisir ulang dengan `ALL`
  (batas `LOOKUP_FALLBACK_MAX_ORDERS = 10.000`), menggabungkan kedua sisiran, lalu mencocokkan
  lagi — log-nya jelas (`… menyisir ulang dengan Semua Status (ALL, maks 10.000 pesanan) ...`).
  Hasil job memuat `status_used` (`ALL` setelah fallback) dan `status_fallback: true`; UI
  menampilkannya di baris ringkasan (`disisir 6.367 pesanan (status ALL, otomatis disisir ulang)`).
* **Kasus nyata 27-12-2026 (dasar fallback ini)**: 10 nomor yang dicari (Shopee `2612271QW7X7X2`,
  `2612271P4VKME2`, `2612271VGE4M3K`, `2612271QSB1KTP`, `2612271QAG33VP`, `2612271U7MJF9J`,
  `2612271TQPC91X` + TikTok `588059121072375261`, `588061039414577086`, `588060317638821267`)
  **semuanya ada** di Ginee, dibuat 15:09–17:16 WIB, tapi berstatus **`PAID`** (sudah dibayar,
  belum diproses) sehingga 0/10 ketemu saat menyisir `READY_TO_SHIP`. Dengan `ALL`: 10/10 ketemu.
* **Pesanan `PAID`/`PENDING_PAYMENT` belum punya No. Resi** (`logisticsTrackingNumber` null/`""`,
  `printInfo.labelPrintStatus: NOT_PRINTED`, `packageId` sudah ada). Karena itu `auto_labels`
  melewati pesanan berstatus `PENDING_PAYMENT`/`PAID` atau tanpa No. Resi, lalu menulis
  penjelasannya di `label_error` ("… belum diproses di Ginee … label tidak bisa dicetak sebelum
  pesanannya diproses. Pesanan lain tetap dicetak."); order lain yang bisa dicetak tetap
  diproses. Di tabel UI kolom No. Resi menampilkan `belum ada` (abu-abu) untuk kasus ini.
* Uji live di server operator: `ALL` 27-12 (3000 pesanan) → ketemu lewat No. Pesanan, No. Resi,
  dan Order ID Ginee (53 dtk); `READY_TO_SHIP` 23-12 (1 pesanan) → 5,6 dtk, label `NOT_PRINTED`;
  TikTok `588005704163230859` (2 nomor: No. Pesanan + resi `JY2721808650`) dengan `auto_labels`
  → 41,9 dtk → `printFastAWB(oms_v3)` → 1 batch 2 halaman rak B13 → ZIP 64 KB.
* `auto_labels=true` menjalankan `fetch-labels` lalu `process-batches` di dalam job yang sama.
  Bila pencetakan gagal (mis. template cetak shop masih *Custom Template*), job tetap **selesai**,
  errornya ditaruh di `label_error` + panel kuning di UI, dan daftar pesanan yang ketemu tetap
  bisa dipakai untuk "Proses & Buat Batch" atau diulang setelah template shop diperbaiki.
* **Alasan per pesanan ikut ditampilkan** (ditambahkan 27-12-2026): `fetch-labels` mencatat order
  yang ditolak Ginee ke chunk sesi (`failed` → `{orderId: alasan}`, plus `labeled_ids` untuk yang
  benar dapat PDF) dan mengembalikan `failed_count`, `failed_orders[]`, `hint`.
  `process-batches` meneruskannya sebagai `missing_label_orders[].reason` (ringkas, mis.
  `PARAMETER_ERROR:Printing does not support custom templates…`) + `missing_label_hint`, sehingga
  panel "tidak mendapat halaman label" menjelaskan **sebabnya**, bukan hanya daftar nomor.
  Efek samping perbaikan: penanda `labelPrintStatus = PRINTED` di index lokal kini hanya untuk
  order yang benar-benar dapat PDF (sebelumnya seluruh isi chunk ikut ditandai).
  Kasus 27-12-2026: 5 order Shopee "SPX Hemat" (`SPXID…`) gagal karena template custom shop
  Shopee-nya, bukan karena SKU banyak / label lebih dari 1 halaman.
* **Hint menyebut channel + shop yang menolak**: `_failed_shop_info()` menarik `channelId` +
  `shopId` + `externalShopId` order gagal lewat batch-get lalu menambahkannya ke `hint`
  (`fetch-labels`) dan `missing_label_hint` (`process-batches`), dan channel-nya dipakai
  `_label_error_hint()` untuk memilih saran yang tepat.
  Kasus 27-12-2026: kelima order gagal milik `SHOPEE_ID` / `shop Ginee SH67A5DB694CEDFD0001C3C7DE`
  (ID shop Shopee `1468895646`), sedangkan 4 order yang berhasil milik
  `SH5FEA972ACFF47E0001959D67` (order Lazada).
* **Hasil uji 28-12-2026 — masalah template itu level CHANNEL Shopee, bukan per-shop/ekspedisi**:
  `printFastAWB` ditolak untuk **semua** order Shopee yang diuji, lintas shop dan ekspedisi
  (3 shop Shopee: `SH67A5…`, `SH5FEA976F…`, `SH6A7316…`; SPX Hemat, SPX Standard, SPX Instant,
  SiCepat REG, Anteraja Economy) padahal *Channel Template Label* untuk Shopee sudah aktif di
  Ginee (Pengaturan Pesanan > Template Label). Dua channel lain **berhasil** dapat `pdfUrl`:
  TikTok (SiCepat — pakai template custom karena TikTok per ekspedisi) dan Lazada.
  Kesimpulan: cetak label Shopee lewat API sedang tidak didukung Ginee untuk akun ini. Jalan
  keluarnya **tidak perlu menunggu Ginee**: pakai sesi dashboard Ginee (bagian 2.6) — order Shopee
  dialihkan otomatis saat "Ambil Label AWB" / "Cari & Ambil Label" (atau lewat tombol **Cetak Label
  Shopee (Dashboard)**), jadi satu klik cetak semua channel. Selama token dashboard belum diset,
  hint mengarahkan ke **Upload PDF Label Manual** (bagian 2.5) — bukan ke setelan template.
* Mode `mock` membuat satu pesanan dummy per nomor (semua dianggap ketemu) supaya alurnya bisa
  diuji tanpa kredensial — lihat tahap `[11]`–`[13]` di `routes/_selftest_ginee_beta.py`.

Gaya lain masih tersedia lewat env (bila akun diberi izin ke sana):

* `GINEE_API_STYLE=doc_v2` — endpoint doc.ginee.com: `POST /openapi/order/v2/list-order`
  (body `size`, `orderStatus`, `createSince`/`createTo` atau `lastUpdateSince`/`lastUpdateTo`,
  `shopIdList`, `orderNumbers`, `channel`, `nextCursor`) dan `POST /openapi/order/v1/print`
  (`orderId` + `documentType`).
* `GINEE_API_STYLE=legacy_v3` — path lama `POST /openapi/order/v3/getOrders` (`pageNo`/`pageSize`)
  + `printAWB` / `printFastAWB` (batch `orderIds`).

**Penting — arti error Ginee yang mudah tertukar** (semuanya HTTP 200, jadi bukan error HTTP):

| Response | Arti | Yang harus dilakukan |
| --- | --- | --- |
| `{"code":"IAM_FAILED","message":"Akun tidak ditemukan"}` | Access key tidak dikenali | Cek `GINEE_ACCESS_KEY` / `GINEE_SECRET_KEY` (key salah, terhapus, atau key sandbox) |
| `{"code":"IAM_FAILED","message":"Access denied, you have no access to this API"}` | Key valid, tapi endpoint yang dipanggil **tidak ada di daftar izin akun** | Pakai endpoint yang terdaftar (gaya `oms_v3`). Cek `GET /api/ginee-v3/status` → `api_style` & `paths` |
| `{"code":"CLIENT_ERROR","message":"HTTP 404 - Not Found"}` | Path tidak terdaftar di gateway | Perbaiki prefix: yang benar `/openapi/v3/oms/...` |
| `{"code":"BUSINESS_ERROR","message":"...custom templates..."}` | Template cetak shop = Custom Template | Ganti ke template channel di dashboard Ginee (lihat catatan di atas) |

`POST /api/ginee-v3/diagnose` menampilkan `hint` yang membedakan kondisi di atas
(27-12-2026: `ok: true` dengan gaya `oms_v3` — kredensial & izin sudah benar).

Mapping SKU dibaca dari tabel Supabase `sku_mappings` (kolom `custom_id, sku, rak, gudang_id`),
difilter `gudang_id` bila diisi, lalu dinormalisasi (huruf besar, tanpa karakter non-alfanumerik).

### 2.3.1 Cepat tapi tetap akurat: berhenti awal + batas waktu + `unverified`

Nomor yang **tidak ada** di Ginee dulu membuat job menyisir seluruh jendela tanggal (bisa ribuan
pesanan) + batch-get semuanya → bermenit-menit. Sekarang (permintaan 29-12-2026):

* **Penyisiran berhenti lebih awal.** Tiap halaman hasil `ListOrder` langsung dimasukkan ke
  `live_index` (kunci: Order ID, No. Pesanan marketplace, No. Resi, No. Paket) dan `stop_check`
  dipanggil per halaman. Begitu semua nomor yang dicari sudah ketemu, halaman berikutnya tidak
  diambil (`Semua nomor yang dicari sudah ketemu — penyisiran dihentikan lebih awal.`).
* **Batch-get hanya untuk yang perlu.** No. Resi yang sudah ada di index lokal
  (`index_orders.tracking_number`) dipakai lebih dulu, jadi order yang sudah dikenal index tidak
  di-batch-get ulang. Sisanya diambil per 100 order dan pengambilan **berhenti** begitu semua nomor
  ketemu (`_enrich_orders_oms(..., stop_check=, deadline=)`).
* **Batas waktu (`time_budget_seconds`, default `LOOKUP_TIME_BUDGET_DEFAULT = 90` dtk; `0` = tanpa
  batas).** Dipakai bersama oleh sisiran `ListOrder`, fallback `ALL`, dan batch-get. UI: field
  **Batas waktu cari (dtk)**.
* **Tidak pernah mengklaim "tidak ditemukan" untuk yang belum tersisir.** Hasil job memisahkan
  `not_found` (penyisiran selesai, memang tidak ada) dari `unverified` (berhenti karena batas
  waktu/pesanan/batch-get gagal) + `search_complete`, `budget_exceeded`, `budget_seconds`. Bila
  penyisiran terpotong, `not_found` dibiarkan **kosong** dan sisanya masuk `unverified`; UI
  menampilkannya sebagai panel kuning *"belum terverifikasi — belum tentu tidak ada"* dengan saran
  mempersempit tanggal / menaikkan batas waktu.
* Hasil job juga memuat `keywords_found` (jumlah nomor ketemu) supaya hitungan UI tidak lagi
  menebak dari `not_found`.

### 2.3.2 Import Excel per batch (sheet `Batch N`)

Tombol **Import Excel Batch** di kartu *Cari & Ambil Label*:

* Membaca semua sheet yang namanya mengandung **`Batch <angka>`** — mis. `Batch 1 (50 Resi - 72 SKU)`,
  `Batch 2 (…), Batch 3 (…)` (toleran salah ketik `Bacth`). Bagian dalam kurung bebas berubah-ubah;
  yang dipakai hanya angka batch-nya sebagai nomor batch. Sheet lain dilewati (disebut di catatan UI).
* Nomor diambil dari **kolom A mulai baris 2** (`A2:A…`), karena `A1` biasanya judul kolom. Sel
  kosong dan duplikat dilewati, urutan dipertahankan. Jumlah resi per batch bebas (tidak harus 50).
* Semua nomor digabung ke kotak teks (bisa diedit/ditambah) lalu dikirim ke `POST /lookup-orders`
  sebagai `batches: [{ name, number, keywords }]`; backend menggabungkannya dengan `keywords` /
  `raw_text` (`_lookup_keywords`).
* Backend menyimpan batch di sesi (`import_batches`) sehingga **Proses & Buat Batch** (baik lewat
  `auto_labels` maupun tombol manual) mengelompokkan file PDF per batch Excel
  (`_group_orders_for_import_batches` → `_write_import_batches` → `_write_batch_files`), bukan
  memotong N resi per file. Order yang tidak ada di batch mana pun masuk grup terakhir
  **"Tanpa Batch (tidak ada di Excel)"** supaya tidak ada resi yang hilang. Nama file tetap
  `Batch_01_50_Resi.pdf` dst. (`index` batch tetap 1..N untuk URL download) dan kartu batch
  menampilkan nama sheet aslinya.
* Hasil job memuat `batch_summary[]` (`name`, `total`, `found`, `not_found`) untuk chip per batch
  (hijau = semua ketemu, kuning = ada yang belum) dan tiap baris `results[]` punya field `batch`.
* Sheet hasil ekspor lama (`Batch 1 (50 Resi - 72 SKU)` dst.) langsung bisa dipakai ulang — aturan
  "Resi per File Batch" tidak berlaku lagi untuk sesi yang memakai import Excel.

### 2.4 Index pesanan aktif (lookup cepat) — `routes/ginee_index.py`

Karena tidak ada filter cari, lookup = menyisir lalu mencocokkan lokal. Biaya nyata
(28-12-2026 ±13:00 WIB): `READY_TO_SHIP` **6.967 pesanan / 70 halaman ≈ 83 dtk**,
`PAID` 901 / 10 hal ≈ 12 dtk, `ALL` satu hari ≈ 65–80 dtk. Supaya tidak menyisir dari nol
tiap kali, backend memelihara **index lokal** `data/ginee_index.sqlite` (SQLite stdlib —
tanpa dependency baru; file cache, boleh dihapus, masuk `.gitignore`):

| Tabel | Isi |
| --- | --- |
| `index_orders` | 1 baris per `orderId`: No. Pesanan, No. Resi, No. paket, status terakhir, status cetak label, `created_at_ms`, `first_seen` / `last_seen` / `last_scan`, `missing_since`, payload JSON |
| `index_keys` | kunci ternormalisasi (`_norm_text`: A–Z0–9) → `order_id`: No. Pesanan (`orderSn`/`externalOrderSn`), Order ID Ginee, No. Resi (AWB), No. paket (`OFG...`) |
| `index_meta` | watermark incremental per status |

**Worker latar** (`_index_worker`, satu per proses; mulai malas dari endpoint `/status`,
`/lookup-orders`, `/sync-orders`, `/index/*`):

| Putaran | Kapan | Status | Jendela | Biaya terukur |
| --- | --- | --- | --- | --- |
| incremental | tiap `GINEE_INDEX_FAST_SECONDS` (120 dtk) | `READY_TO_SHIP`, `PENDING_PAYMENT` | sejak watermark − 10 menit | 1–2 hal ≈ 1–3 dtk |
| penuh | tiap `GINEE_INDEX_FULL_SECONDS` (900 dtk) | `READY_TO_SHIP`, `PAID`, `PENDING_PAYMENT` | `GINEE_INDEX_WINDOW_HOURS` (30 jam) | ±70 hal ≈ 85–100 dtk (putaran pertama 192 dtk karena batch-get semua pesanan) |

* Detail (No. Resi & No. paket) hanya ada di `batch-get`, jadi worker memanggil `batch-get`
  **hanya untuk baris baru atau yang belum punya No. Resi** (`OrderIndex.tracking_map`),
  bukan untuk 7.000 pesanan di tiap putaran.
* Setelah sisiran penuh sebuah status berhasil (dan tidak terpotong
  `GINEE_INDEX_MAX_ORDERS = 12.000`), baris status itu yang tidak muncul lagi ditandai
  `missing_since` → keluar dari hitungan **aktif** di UI (“sudah tidak aktif (pindah status
  / lewat jendela)”). Inilah yang membuat daftar “siap kirim” menyusut sendiri saat paket
  pindah ke `SHIPPING`. Baris itu masih bisa dipakai mencari dan baru dihapus setelah
  `GINEE_INDEX_RETENTION_DAYS` (5 hari).
* Worker **mengalah** saat ada job operator berjalan (`_user_job_active()`): penyegaran
  ditunda 3 dtk supaya tidak berebut kuota QPS Ginee (5/dtk). `ginee_request` kini juga
  mengulang otomatis pada HTTP 429/503 (jeda 1 / 2,5 / 4 dtk) — sebelumnya 429 langsung
  menggagalkan job.
* Index juga “belajar” dari pekerjaan manual: hasil Sinkronkan Pesanan, hasil lookup yang
  disisir langsung, dan verifikasi live ikut di-upsert; job Ambil Label AWB menandai
  `label_print_status = PRINTED`.

**Lookup memakai index** (`use_index` default `true`; checkbox *“Cari dari index dulu
(cepat)”* di panel Cari Pesanan):

1. `OrderIndex.lookup(keywords)` → kandidat `orderId` (milidetik). Log: `Index lokal: 4 dari
   4 nomor ada kandidat (3 pesanan, index umur 29 dtk) — verifikasi live ke Ginee ...`
2. Verifikasi live: `batch-get` hanya untuk orderId kandidat → status, No. Resi, status
   cetak label tetap real-time. Hasil job memuat `lookup_source = "index"` (+ `index_hits`,
   `index_age_seconds`), `scanned_orders = 0`, dan log `Semua nomor sudah ketemu dari index —
   Ginee tidak perlu disisir.` UI menampilkan `dari index (4 nomor, umur index 29 dtk lalu,
   diverifikasi live)`.
3. Kata kunci yang **tidak** ada di index → disisir langsung seperti biasa
   (`lookup_source = "index+live"` bila sebagian dari index, `"live"` bila tidak sama
   sekali). Index tidak pernah membuat “tidak ditemukan” palsu.

Hasil uji live 28-12-2026 (server operator, `auto_labels=false`):

| Kasus | Tanpa index | Dengan index |
| --- | --- | --- |
| 2 No. Pesanan + 1 No. Resi (AWB) + 1 pesanan `PAID` | ±90 dtk (70 hal) | **6,3 dtk**, `lookup_source=index`, 4/4 ketemu, 0 halaman disisir |
| No. Pesanan di luar jendela index (dibuat 32–48 jam lalu) | — | 110,5 dtk, `lookup_source=live`, 6.968 pesanan disisir, tetap ketemu |

Batasan: tanpa webhook Ginee, “real time” = umur data index (≤ 2 menit untuk
`READY_TO_SHIP` / `PENDING_PAYMENT`, ≤ 15 menit untuk sisiran penuh); index hanya mencakup
jendela 30 jam; SQLite lokal hanya di PC operator (tidak sinkron antar-PC).

### 2.5 Jalur cadangan: upload PDF label manual (bila token dashboard belum diset/kadaluarsa)

Sejak 2.6 ada, jalur ini **tidak wajib lagi**: order Shopee dicetak otomatis lewat sesi dashboard
Ginee oleh "Ambil Label AWB" / "Cari & Ambil Label". Upload manual tetap disediakan untuk keadaan
darurat — token `GINEE_DASHBOARD_TOKEN` belum diset atau sudah kedaluwarsa, order tetap ditolak
dashboard, atau label datang dari luar aplikasi:

1. Di dashboard Ginee: filter order Shopee → pilih semua → **Print** label (bisa massal) → simpan
   sebagai PDF (kalau hasilnya ZIP, ekstrak dulu — boleh juga upload ZIP-nya satu per satu PDF-nya).
2. Di halaman *Ginee API Sync (Beta)*: setelah **Ambil Label AWB** (order non-Shopee dapat label
   dari API, order Shopee masuk daftar "ditolak"), klik **Upload PDF Label Manual** dan pilih PDF
   tadi. Klik ulang tombol ini untuk beberapa file PDF.
3. Klik **Proses & Buat Batch** seperti biasa — halaman hasil upload ikut diurutkan per Zona/Nomor
   Rak dan dipotong per N resi bersama label dari API.

Cara kerjanya (`POST /api/ginee-v3/manual-labels`, multipart: `session_id`, `file`,
`order_ids` opsional, `mode`):

* PDF tidak dikirim ke Ginee sama sekali — backend hanya membaca teks tiap halaman (PyMuPDF) lalu
  mencocokkannya ke pesanan sesi dengan `_match_label_pages()` (kunci: No. Resi → No. Pesanan →
  Order ID, sama seperti pencocokan label dari API).
* Halaman yang cocok disimpan sebagai chunk sesi `source="upload-manual"` (`local_pages` berisi
  halaman PDF dalam base64, in-memory, ikut terhapus saat sesi kedaluwarsa 3 jam) dan dipakai oleh
  `POST /process-batches` tanpa mengunduh apa pun.
* Respons: `matched_orders`, `pages_matched`, `unmatched_pages`, `orders[]`
  (`orderId`/`orderSn`/`trackingNumber`/`pages`). Halaman yang tidak cocok dilaporkan sebagai
  `unmatched_pages` (biasanya label order di luar sesi/daftar terpilih).
* Penanda `labelPrintStatus = PRINTED` di index lokal ikut diisi untuk order yang cocok (mode live).

Self-test tahap `[3b]`/`[3c]` menguji jalur ini: sesi mock 4 order → upload PDF label 1 halaman →
`matched_orders=1`, `unmatched_pages=0` → `process-batches` menghasilkan 1 batch / 1 resi /
1 halaman dari halaman upload tadi.

### 2.6 Cetak label Shopee lewat sesi dashboard Ginee (job `dashboard-labels`)

Open API Ginee **tidak bisa** mencetak label channel Shopee (SEMUA shop & ekspedisi Shopee ditolak
`Printing does not support custom templates`, sedangkan TikTok/Lazada normal). Dashboard Ginee
sendiri bisa — jadi backend memanggil endpoint internal yang dipakai dashboard:

```
POST https://erp.ginee.com/saas/order-print/create
     {"docType":"SHIPPING_LABEL","executeType":"SYNC","orderIds":["SO…", …]}
  -> {"code":"SUCCESS","data":{"docContents":["https://cdn-biz-prod-oss.ginee.com/….pdf?Expires=…"]}}
```

Hasil uji live 28-12-2026 (akun operator):

| orderIds sekali panggil | Hasil |
| --- | --- |
| 10 (order Shopee) | SUCCESS → 1 PDF gabungan **10 halaman** (418 KB), semua order jadi `PRINTED` di Ginee |
| 150 / 500 / 1.000 / 1.200 | SUCCESS → 1 PDF gabungan (tidak ada batas 100) |
| 1.400 | HTTP **504** (gateway timeout — file terlalu lama dibuat) |
| 1.600 / 1.800 / 2.000 | `PARAMETER_ERROR: File gagal disediakan, Coba lagi nanti` |

Karena itu chunk default = **500 order per panggilan** (`GINEE_DASHBOARD_CHUNK_SIZE`), dan chunk yang
gagal otomatis **dipecah dua lalu dicoba ulang** (sampai 25 order sekaligus) — jadi kasus 504/terlalu
besar tidak langsung menggagalkan job. Satu panggilan hanya butuh **Bearer token** (cookie tidak
dipakai); token = header `authorization` dari request dashboard, berlaku ±30 hari.

Cara pakai:

1. Ambil token: login ke <https://erp.ginee.com> → DevTools (F12) → tab **Network** → klik salah satu
   request (mis. `order-print`) → klik kanan → **Copy → Copy as cURL** → ambil bagian
   `authorization: Bearer eyJ…` → simpan di `.env.ginee`:
   ```dotenv
   GINEE_DASHBOARD_TOKEN=eyJhbGciOiJSUzI1NiJ9…
   # (prefix "Bearer " boleh ikut ditulis, backend membuangnya)
   ```
   lalu **restart backend**. Token kedaluwarsa → jawaban `TOKEN_INVALID` (pesan di UI menyuruh ulangi
   langkah ini).
2. Di halaman *Ginee API Sync (Beta)*: sinkronkan/lookup pesanan → pilih order → klik
   **Ambil Label AWB** seperti biasa. Order ber-channel `SHOPEE*` **otomatis dialihkan** ke sesi
   dashboard (`_shopee_route_split`), order channel lain tetap lewat Open API — jadi satu klik
   mencetak semua channel dan tidak ada lagi pesan "Printing does not support custom templates".
   Tombol terpisah **Cetak Label Shopee (Dashboard)** (biru muda, di sebelah "Ambil Label AWB")
   tetap ada untuk mencetak khusus order Shopee (mis. bila "Proses & Buat Batch" ingin dijalankan
   terpisah).
3. Klik **Proses & Buat Batch** seperti biasa — halaman PDF gabungan dicocokkan ke pesanan lewat
   `_match_label_pages()` (No. Resi → No. Pesanan → Order ID), lalu diurutkan per Zona/Nomor Rak dan
   dipotong per N resi.

Backend (`_dashboard_labels_runner`):

* Chunk disimpan di sesi sebagai `label_chunks` dengan `source="ginee-dashboard"` + `pdf_urls`
  (presigned URL CDN Ginee, tanpa login). `process-batches` mengunduh URL itu lalu mencocokkan
  halaman seperti label dari API — tidak ada kode baru di jalur batch.
* **Routing otomatis** (`_shopee_route_split`, dipakai `_fetch_labels_runner`): saat "Ambil Label
  AWB" / `lookup-orders` + `auto_labels` dijalankan dan token dashboard diset, order ber-channel
  `SHOPEE*` dicetak lewat `_dashboard_labels_runner`, sisanya lewat Open API. Jadi operator tidak
  lagi melihat error `Printing does not support custom templates`; hasil `fetch-labels` menambah
  field `dashboard_orders` (jumlah order Shopee yang dialihkan). Bila jalur dashboard gagal padahal
  channel lain dapat label, order Shopee masuk `failed_orders` + `hint` (TOKEN_INVALID → perbarui
  `GINEE_DASHBOARD_TOKEN`; "jumlah order terlalu banyak" → kecilkan `GINEE_DASHBOARD_CHUNK_SIZE`).
  Chunk Open API yang gagal total tidak menghentikan jalur dashboard: job tetap `done` dengan
  `failed_orders` berisi order yang ditolak (mis. 28-12-2026 TikTok `Label pengiriman Channel belum
  tergenerate` → hint "Sinkronkan Pesanan" lalu ulangi). Job hanya gagal (HTTP 502) bila **tidak ada
  satu pun** PDF dari kedua jalur.
* `labelPrintStatus` di index lokal ditandai `PRINTED` (order memang tercetak di Ginee).
* Respons job sama bentuknya dengan `fetch-labels`: `chunks`, `chunk_size`, `orders_covered`,
  `total_pdf_urls`, `failed_count`, `failed_orders[]`, `details[]`.
* Bila token belum diset, `GET /status` membalas `dashboard.configured=false` dan UI menampilkan
  petunjuk; `POST /dashboard-labels` membalas HTTP 400 dengan langkah pengambilan token.
* Token sesi = password-equivalent: simpan hanya di `.env.ginee` (gitignored), jangan di-commit /
  dikirim ke chat. Bila bocor: logout dari erp.ginee.com lalu login ulang (token lama mati).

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
| POST | `/lookup-orders` | Mulai job cari dari daftar No. Pesanan / No. Resi (opsional `batches` dari import Excel, `time_budget_seconds`, `auto_labels` → langsung label + batch PDF) → `{ job_id }` |
| POST | `/fetch-labels` | Mulai job ambil PDF label per chunk → `{ job_id }` |
| POST | `/dashboard-labels` | Mulai job cetak label lewat sesi dashboard Ginee (`GINEE_DASHBOARD_TOKEN`) — jalur Shopee, ribuan order per job → `{ job_id }` |
| POST | `/manual-labels` | Upload PDF label hasil cetak manual dari dashboard Ginee (multipart `session_id`, `file`, opsional `order_ids`) → `{ matched_orders, pages_matched, unmatched_pages, orders }`; dipakai untuk order yang ditolak API cetak (mis. Shopee) |
| POST | `/process-batches` | Mulai job potong PDF jadi N resi/file + ZIP (atau per batch Excel bila sesi berasal dari `batches`) → `{ job_id }` |
| GET | `/jobs/{job_id}` | Polling status/progress/log/hasil |
| GET | `/index/status` | Ringkasan index pesanan aktif + status worker (`by_status`, `moved_by_status`, `last_run_ago`, `next_run_in`, `intervals`) |
| POST | `/index/refresh` | Minta worker menyegarkan index sekarang (tanpa menunggu jadwal) → `{ ok, queued }` |
| POST | `/index/reset` | Kosongkan index (cache) — worker mengisi ulang dari awal |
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
`[0]` hint error (termasuk hint Shopee + hint kegagalan dashboard) & `[0a]` routing channel
(`_shopee_route_split`: `SHOPEE*` → dashboard, channel lain → Open API),
`[0b]` helper jalur dashboard Ginee (body `order-print/create` + `_strip_bearer`) dan `[1b]` blok `status.dashboard`
(configured == token_set, chunk_size, print_path) — semuanya tanpa memanggil Ginee,
`[3b]`/`[3c]` upload PDF label manual di sesi mock terpisah (4 order) → 1 batch / 1 resi dari halaman upload,
lalu `[9] GET /history` dan `[10] GET /history/{session_id}` (keduanya otomatis dilewati bila state store belum siap),
lalu `[11]`–`[13]` job `lookup-orders`: 3 nomor dari teks tempelan → ketemu 3/3 → `auto_labels` → 1 batch 3 halaman
→ ZIP, dan daftar kosong ditolak; `[13a]` import Excel (`batches` 3 sheet: 3/2/4 nomor) → 3 file batch dengan
jumlah resi `[3, 2, 4]` (batch Excel, `batch_mode=excel`, `batch_size=50` diabaikan) + `batch_summary` + kolom
`batch`; `[13b]` `_group_orders_for_import_batches` (urutan kolom A + grup "Tanpa Batch");
`[16a]`–`[16c]` job lookup **live** dengan Ginee palsu (tanpa jaringan): berhenti di halaman 1 saat semua nomor
ketemu, No. Resi dicocokkan lewat batch-get yang berhenti di chunk yang cocok, dan nomor yang tidak ada dengan
`time_budget_seconds` kecil → `unverified` (bukan `not_found`) tanpa batch-get; `[17]` cetak label OMS V3
**paralel** (`_request_labels_oms` dengan Ginee palsu: 8 order, panggilan bersamaan maks ≥ 2 — bukan
satu-persatu seperti dulu). Self-test memaksa
`GINEE_INDEX_ENABLED=0` + `GINEE_INDEX_PATH` di folder temp supaya tidak memanggil Ginee; `[14]`
`GET /index/status` (harus `enabled: false`) dan `[15]` `POST /index/reset` tetap diuji.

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
| `index.ts` | Pintu masuk / re-export untuk `App.tsx` (default = versi ber-PIN) |
| `GineeBetaPinGate.tsx` | Gerbang PIN halaman (PIN sama dengan menu Admin, sesi 6 jam) + tombol **Kunci halaman** |
| `GineeApiSyncBetaGated.tsx` | Pembungkus `GineeBetaPinGate` + `GineeApiSyncBeta` (default export `index.ts`) |
| `GineeApiSyncBeta.tsx` | Seluruh UI fitur (satu komponen + 4 subkomponen lokal: `InfoChip`, `Field`, `BatchCard`, `LookupTable`) + import Excel batch (`xlsx`: sheet `Batch N`, kolom A mulai A2) & field **Batas waktu cari** |
| `gineeBetaApi.ts` | Klien HTTP + `waitForJob` + `absBetaUrl` |
| `types.ts` | Tipe payload backend |

## 7. Deploy ke folder operator (backend lokal)

Backend yang dipakai aplikasi online bukan folder ini, melainkan folder operator
`%USERPROFILE%\Documents\script\shipping-label-customizer` (di PC ini:
`OneDrive\Dokumen\script\shipping-label-customizer`), yang dijalankan lewat `start.bat`.

1. Copy 5 file dari `routes\` ke `<folder operator>\routes\`:
   `__init__.py`, `ginee_api_beta.py`, `ginee_v3_client.py`, `ginee_index.py`, `_selftest_ginee_beta.py`.
   Minimal setelah perubahan gaya `oms_v3`: `ginee_v3_client.py` + `ginee_api_beta.py`.
   Minimal untuk perubahan 29-12-2026 (import Excel batch + batas waktu cari + `unverified` +
   cetak label paralel): `ginee_api_beta.py` saja (plus `_selftest_ginee_beta.py` bila ingin
   menjalankan self-test di operator). Cetak paralel default 4 langsung aktif tanpanya;
   `ginee_v3_client.py` perlu disalin hanya bila ingin mengubah `GINEE_PRINT_CONCURRENCY`
   lewat `.env.ginee` (file lama membuat kunci itu diabaikan → tetap default 4).
   Fitur index pesanan aktif butuh **`ginee_index.py`** juga (kalau tidak ada: `ImportError`
   saat modul dimuat → seluruh router `/api/ginee-v3` mati).
   **Cek wajib setelah deploy index:** `GET /api/ginee-v3/index/status` → `enabled: true`,
   `worker_running: true`; setelah ±2–4 menit `runs ≥ 1` dan `active > 0`
   (file `data\ginee_index.sqlite` muncul di folder operator).
   **Cek wajib setelah deploy:** `GET /api/ginee-v3/status` harus menampilkan
   `"api_style": "oms_v3"` dan `paths.batch_get = "/openapi/v3/oms/order/item/batch-get"`.
   Kalau masih `doc_v2`, folder operator belum tersalin (error yang muncul:
   `ListOrder gagal. HTTP 200: Access denied, you have no access to this API`).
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
