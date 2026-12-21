# Rencana: Arsip R2 ke Cloudflare gagal (CORS preflight `/auth/session`)

## Jawaban singkat atas pertanyaan "ini gak terkirim ke cloudflare ya?"

Benar, arsip file TIDAK terkirim ke Cloudflare R2. Tetapi data utama AMAN:

| Data | Status | Bukti dari log |
|---|---|---|
| Riwayat proses (`label_process_history`) | Tersimpan | `[SUPABASE] Saved successfully: [{...}]` |
| 50 item hasil match (`processed_items`) | Tersimpan | `[SUPABASE] Saved 50 matched items to processed_items` |
| Riwayat + item di DB lokal (IndexedDB) | Tersimpan | `[LOCAL] Saved 50 items to local DB` |
| Salinan file (Excel asli, PDF asli, PDF hasil, Packing List) ke R2 | GAGAL | `[R2] Gagal membuat sesi R2: TypeError: Failed to fetch` |

Jadi yang hilang hanya arsip file di R2, bukan hasil kerja. Aplikasi sudah degrade dengan benar.

## Akar masalah (berbasis bukti kode, bukan dugaan)

Kode Worker di [`r2-worker/src/index.ts`](r2-worker/src/index.ts:920) SUDAH benar:

- Baris 922-924: `OPTIONS` mengembalikan `204` dengan `corsHeaders(...)`.
- Baris 58-86: `isOriginAllowed` sudah mengizinkan `labelflow.my.id` dan subdomainnya.
- Baris 29 [`r2-worker/wrangler.jsonc`](r2-worker/wrangler.jsonc:29): `ALLOWED_ORIGINS` sudah memuat `https://www.labelflow.my.id`.

Artinya, kalau Worker versi ini yang melayani request, preflight TIDAK mungkin gagal. Terlebih lagi [`corsHeaders()`](r2-worker/src/index.ts:88) selalu mengisi `Access-Control-Allow-Origin` (fallback ke `https://pro-pulsar-476713-s9.web.app`), sehingga error yang muncul seharusnya berbunyi "header has a value that is not equal to the supplied origin", BUKAN "No 'Access-Control-Allow-Origin' header is present".

Kesimpulan: response yang diterima browser bukan berasal dari Worker versi di repo ini. Tiga penyebab yang mungkin, urut dari paling mungkin:

1. **Worker belum/tidak ter-deploy** di `labelflow-r2-broker.jgilbeth92.workers.dev` (dihapus, di-rename, atau subdomain `jgilbeth92` berubah). Cloudflare membalas halaman error tanpa header CORS, persis seperti gejala di log.
2. **Worker ter-deploy tetapi versi lama** (sebelum handler `OPTIONS` dan `isOriginAllowed` ada).
3. **Request dihentikan sebelum Worker**: Cloudflare Access, WAF/Bot Fight Mode, atau rate limit, yang membalas challenge page tanpa CORS.

Catatan tambahan: kredensial TIDAK bermasalah. `[R2] Gagal membuat sesi R2: TypeError: Failed to fetch` berasal dari blok `catch` di [`loginR2Session()`](src/utils/r2Storage.ts:104), yang hanya tercapai kalau username dan password berhasil dibaca dari `user_session` atau `remember_me_creds`. Jadi kegagalan murni di lapisan jaringan/CORS, bukan login.

## Rencana perbaikan

### Fase 1: Buktikan kondisi Worker live (tanpa mengubah apa pun)

1. Probe `GET https://labelflow-r2-broker.jgilbeth92.workers.dev/health` dengan header `Origin: https://www.labelflow.my.id`, catat status dan ada/tidaknya `Access-Control-Allow-Origin`.
2. Probe `OPTIONS /auth/session` dengan `Access-Control-Request-Method: POST` dan `Access-Control-Request-Headers: content-type`, catat status dan header CORS.
3. Probe `POST /auth/session` dengan kredensial dummy, pastikan balasan JSON `401` (berarti Worker hidup) atau halaman error Cloudflare (berarti Worker mati).
4. Simpulkan: Worker hidup dengan kode lama, Worker hidup dengan kode baru, atau Worker tidak ada.

### Fase 2: Perbaiki sisi Worker

5. Kalau Worker tidak ada atau versi lama: deploy ulang dari folder `r2-worker` dengan `npx wrangler deploy`, lalu pastikan secret `AUTH_TOKEN_SECRET` dan `SUPABASE_KEY` terpasang lewat `npx wrangler secret put`.
6. Perbaiki bug fallback CORS di [`corsHeaders()`](r2-worker/src/index.ts:88): jangan pernah mengirim origin asing `https://pro-pulsar-476713-s9.web.app` sebagai `Access-Control-Allow-Origin`. Kalau origin tidak diizinkan, hilangkan header itu dan balas `403` yang jelas, supaya pesan error di browser jujur dan tidak menyesatkan.
7. Tambahkan `Access-Control-Allow-Credentials` tidak diperlukan (token dikirim lewat header `Authorization`, bukan cookie), jadi cukup pastikan `Vary: Origin` tetap ada.
8. Deploy ulang dan ulangi probe Fase 1 langkah 1-3, target: `OPTIONS` balas `204` dengan `Access-Control-Allow-Origin: https://www.labelflow.my.id`.

### Fase 3: Perkuat sisi frontend agar tidak menggantung dan tidak menyesatkan

9. Tambahkan `AbortController` dengan timeout 8 detik di [`loginR2Session()`](src/utils/r2Storage.ts:87). Saat ini fetch tanpa timeout, sehingga di jaringan buruk promise bisa menggantung lama.
10. Bedakan pesan kegagalan: "Broker arsip R2 tidak terjangkau" (jaringan/CORS) versus "Kredensial arsip R2 ditolak" (401). Sekarang keduanya jatuh ke pesan yang sama.
11. Cegah percobaan berulang dalam satu batch: simpan status gagal sesi di memori (misalnya `r2SessionUnavailableUntil`) dan lewati percobaan berikutnya selama beberapa menit, supaya log tidak dibanjiri error yang sama.
12. Pastikan kegagalan arsip tidak pernah memblokir alur utama: verifikasi [`archiveToCloudR2()`](src/App.tsx:1700) tetap dipanggil tanpa `await` yang bisa menggagalkan proses, dan toast tetap informatif.

### Fase 4: Verifikasi dan laporkan

13. Jalankan `npx tsc --noEmit` dan `npm run build`, pastikan tidak ada error baru.
14. Uji satu batch nyata di production: konfirmasi riwayat masuk Supabase, item masuk `processed_items`, dan arsip R2 berhasil (cek `r2_status` menjadi `ready` di `label_process_history`).
15. Laporkan hasil dengan angka nyata, bukan klaim.

## Temuan sampingan (prioritas rendah, terpisah)

- `[LOCAL] History saved locally, ID: undefined` di [`saveToHistory()`](src/App.tsx:1788): `saveHistoryToLocal` tidak mengembalikan ID. Akibatnya hapus/undo riwayat lokal berbasis ID tidak berfungsi. Perlu diperiksa terpisah.
- Kalau operator membuka aplikasi lewat [`buka_labelflow.bat`](buka_labelflow.bat:1) (Chrome dengan `--disable-web-security`), CORS sebenarnya dilewati. Error ini muncul karena pengujian dilakukan di browser normal. Ini bukan solusi, hanya penjelas mengapa gejalanya tidak konsisten antar PC.

## Yang perlu diputuskan pengguna

- Apakah Worker `labelflow-r2-broker` memang masih dipakai sebagai broker arsip, atau arsip R2 mau dimatikan saja karena data utama sudah aman di Supabase dan DB lokal.
- Kalau tetap dipakai: siapa yang punya akses `wrangler` ke akun Cloudflare `jgilbeth92` untuk deploy dan memasang secret.
