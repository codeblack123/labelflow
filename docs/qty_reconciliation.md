# Rekonsiliasi Qty Excel vs PDF Asli

Dokumen ini menjelaskan celah yang ditutup, cara kerja kontrol, mode operasi, langkah setup, dan residual risk dari fitur rekonsiliasi qty pada alur Custom Label.

## 1. Celah yang Ditutup

Alur import Excel di Custom Label mengagregasi qty per AWB/ID Pesanan dengan cara **menjumlahkan** baris yang punya MSKU sama. Kode agregasi ini ada di `main.py` (sekitar baris 7466-7479) dan perilakunya disengaja, karena export marketplace seperti Lazada dan Ginee memang bisa mengeluarkan satu baris per unit.

Masalahnya, agregasi ini tidak pernah membandingkan hasilnya dengan qty pada **PDF resi asli**. Akibatnya muncul vektor fraud internal:

1. Staf memesan 1 pcs barang mahal.
2. Staf mengedit Excel, menduplikasi baris ke bawah sehingga qty jadi 2.
3. Picker membaca 2, packing membaca 2.
4. PDF resi asli dan marketplace tetap menunjukkan 1.

Selisih 1 pcs ini langsung menjadi kerugian, dan hanya label custom yang salah. Sebelum fitur ini, satu-satunya pembanding PDF asli adalah endpoint `/toolkit/verify-labels`, yang tidak sadar qty dan tidak pernah dipanggil saat proses label berjalan.

Kontrol utama yang dipilih adalah **rekonsiliasi qty terhadap tabel produk di PDF resi asli**. PDF asli adalah sumber kebenaran karena berasal dari marketplace dan tidak bisa diedit staf. Rekonsiliasi ini menutup vektor inflasi qty tanpa mengubah logika agregasi yang sudah ada.

## 2. Arsitektur

Alur data dari upload sampai blokir:

```
Excel upload
   |
   v
Agregasi qty per AWB/ID (logika lama, tidak diubah)
   |
   v
pdf_qty_parser.parse_pdf_product_tables(doc)   <-- baca tabel produk PDF asli
   |
   v
reconcile_excel_with_original_pdf(...)          <-- bandingkan excel_qty vs pdf_qty
   |
   +--> excel_qty > pdf_qty  => blocking (409 QTY_MISMATCH)
   +--> excel_qty < pdf_qty  => warning
   +--> SKU tidak ada di PDF => warning
   +--> SKU tidak ada di Excel => warning
   +--> PDF tak terbaca => warning (fail-soft)
   |
   v
save_qty_audit_rows(...)  -> tabel label_qty_audit (best effort)
   |
   v
Frontend: QtyMismatchModal (jika 409)
```

Komponen utama:

- `pdf_qty_parser.py`: modul murni PDF. Tidak mengimpor `main.py` supaya tidak ada circular import, dan tidak pernah melempar exception. Fungsi publik: `parse_product_table`, `parse_pdf_product_tables`, `sku_qty_map`, `normalize_sku`.
- `reconcile_excel_with_original_pdf()` di `main.py`: membandingkan `awb_to_items` (hasil agregasi Excel) dengan peta SKU ke qty dari PDF, per AWB/ID Pesanan.
- `build_qty_mismatch_detail()`: membentuk payload `409` dengan `code: "QTY_MISMATCH"`.
- `save_qty_audit_rows()`: menyimpan jejak audit ke Supabase, gagal secara senyap bila tabel belum ada.
- `QtyMismatchModal.tsx`: modal frontend yang menampilkan daftar selisih.

Rekonsiliasi dipanggil di dua endpoint proses, `/process-labels` dan `/process-labels-with-stats`, tepat setelah `unmatched_excel` dihitung. Di titik itu `all_pages`, `awb_to_id_mapping`, dan `awb_to_items` sudah terisi lengkap.

Catatan implementasi penting: blok integrasi memakai `sanitize_gudang_id(gudang_id)` secara langsung, bukan `clean_gid`. Variabel `clean_gid` hanya ter-assign di dalam blok format tertentu, sehingga memakainya di jalur standar bisa memicu `NameError`.

## 3. Mode Operasi

Mode dibaca dari feature flag `toolkit_feature_locks` dengan kunci `qty_reconciliation_mode_<mode>`. Ada tiga mode:

| Mode | Perilaku |
|------|----------|
| `off` | Rekonsiliasi dilewati sepenuhnya. Tidak ada audit, tidak ada blokir. |
| `audit` | Rekonsiliasi berjalan dan audit disimpan, tetapi tidak pernah memblokir. Cocok untuk masa uji coba. |
| `enforce` | Rekonsiliasi berjalan, audit disimpan, dan `excel_qty > pdf_qty` memblokir proses dengan `409 QTY_MISMATCH`. |

Default adalah **`enforce`** (blokir langsung), sesuai keputusan pemilik sistem. Bila tidak ada flag yang cocok, `get_qty_reconciliation_mode()` mengembalikan `enforce`.

Aturan keputusan per baris:

- `excel_qty > pdf_qty`: **blocking**. Ini satu-satunya kondisi yang memblokir, karena inilah vektor inflasi qty.
- `excel_qty < pdf_qty`: warning. Bisa jadi karena pemecahan paket atau alasan operasional lain, jadi tidak diblokir.
- SKU ada di Excel tapi tidak ada di PDF: warning.
- SKU ada di PDF tapi tidak ada di Excel: warning.
- PDF tidak bisa diparse: warning (fail-soft). Format label yang tidak dikenal tidak boleh menghentikan alur yang sudah berjalan.

## 4. Endpoint Admin

Tiga endpoint untuk operasional dan audit:

- `GET /admin/qty-reconciliation/mode`: mengembalikan mode aktif dan daftar mode yang tersedia.
- `POST /admin/qty-reconciliation/mode`: mengubah mode. Body `{ "mode": "off" | "audit" | "enforce" }`. Mode tidak valid ditolak dengan `400`. Endpoint ini menyinkronkan flag di Supabase dan cache lokal `toolkit_features_cache.json`.
- `GET /admin/qty-reconciliation/audit`: membaca jejak audit terbaru. Mendukung filter `limit`, `status`, `order_id`, dan `gudang_id`.

Di frontend, pengaturan mode tersedia di `AdminToolkitFeatures.tsx` melalui panel tiga tombol (Nonaktif, Audit Saja, Blokir/Enforce). Perubahan mode langsung tersimpan lewat endpoint `POST` di atas.

## 5. Langkah Setup Wajib

Sebelum fitur aktif penuh, jalankan skrip SQL berikut di Supabase:

```
sql/setup_label_qty_audit.sql
```

Skrip ini membuat:

- Tabel `label_qty_audit` dengan kolom `id`, `created_at`, `tenant_id`, `gudang_id`, `username`, `picker_name`, `excel_filename`, `order_id`, `sku`, `excel_qty`, `pdf_qty`, `status`, `mode`, `reason`, `page_index`.
- Empat index untuk query audit.
- Seed feature flag `qty_reconciliation_mode_enforce` (hanya bila belum ada kunci `qty_reconciliation_mode_*`).

Bila tabel belum dibuat, `save_qty_audit_rows()` gagal secara senyap dan proses tetap berjalan. Artinya blokir `enforce` tetap bekerja walau audit belum tersimpan, tetapi jejak audit tidak akan tercatat sampai skrip SQL dijalankan.

## 6. Residual Risk

Beberapa hal yang perlu dipahami dan dipantau:

- **Fail-soft pada PDF tak terbaca.** Bila tabel produk tidak bisa diparse (format label baru atau PDF rusak), rekonsiliasi hanya memberi warning. Ini disengaja agar tidak memblokir alur yang sudah baik, tetapi berarti format label yang belum dikenal belum terlindungi sampai parser diperbarui.
- **Pencocokan SKU fuzzy.** `_qty_recon_fuzzy_lookup()` mencoba exact match, substring dua arah, dan kesamaan 12 karakter terakhir. Pencocokan fuzzy bisa salah pasang pada SKU yang sangat mirip. Bila ragu, prioritaskan perbaikan data SKU di sumber.
- **`excel_qty < pdf_qty` dan SKU hilang hanya warning.** Kasus ini tidak memblokir. Bila ada pola penyalahgunaan yang memanfaatkan under-qty, perlu ditinjau ulang kebijakannya.
- **Normalisasi SKU.** `normalize_sku()` membuang karakter non-alfanumerik dan mengubah ke huruf besar, sehingga `SKU-MAHAL-999` dan `SKUMAHAL999` dianggap sama. Ini disengaja, tetapi perlu diketahui saat membaca audit.
- **Ketergantungan pada kualitas PDF asli.** Bila PDF resi asli sendiri tidak memuat tabel produk yang jelas, rekonsiliasi tidak bisa membandingkan dan akan fail-soft.

## 7. Verifikasi

Tiga lapis pengujian yang sudah dijalankan dan lulus:

- Unit test murni: `scratch/test_qty_reconciliation.py`, 36 cek lulus (skenario normal, inflasi, under-qty, SKU mismatch dua arah, PDF kosong, mode off, mode audit, kontrak payload 409, validasi qty per baris).
- Analisis scope statis: `scratch/check_recon_scope.py`, memastikan kedua endpoint tidak punya nama global yang belum terdefinisi.
- Uji integrasi HTTP: `scratch/test_recon_http.py`, 23 cek lulus (mode endpoint, audit endpoint, mode invalid, 409 di kedua endpoint, jalur normal, mode audit, mode off, PDF kosong fail-soft).
