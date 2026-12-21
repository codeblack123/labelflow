# Rencana Perbaikan: Backend Gagal Start Karena Modul Hilang

## Gejala

`start_app.py` menjalankan uvicorn dari `C:\Users\jgilb\OneDrive\Dokumen\script\shipping-label-customizer`, lalu berhenti dengan:

```
File "...\script\shipping-label-customizer\main.py", line 36, in <module>
    from pdf_qty_parser import parse_product_table, sku_qty_map, normalize_sku
ModuleNotFoundError: No module named 'pdf_qty_parser'
```

## Akar masalah

Folder server lokal itu berisi `main.py` versi baru (sudah memuat import rekonsiliasi qty di baris 36), tetapi `pdf_qty_parser.py` tidak ikut tersalin. Workspace ini sudah punya modul tersebut, jadi yang kurang hanya satu berkas.

## Langkah perbaikan

1. Salin `pdf_qty_parser.py` dari workspace ini ke `C:\Users\jgilb\OneDrive\Dokumen\script\shipping-label-customizer\`.
2. Pastikan `PyMuPDF` (`fitz`) terpasang di environment Python yang dipakai server. Modul ini mengimpornya di baris 25.
3. Jalankan ulang `start_app.py`, lalu cek `http://127.0.0.1:8001/backend-version` mengembalikan 200.
4. Bila masih gagal, bandingkan `main.py` di kedua folder. Bila hash-nya berbeda, salin juga `main.py` dari workspace agar versi backend dan frontend cocok.

## Catatan

Perbaikan ini tidak menyentuh kode aplikasi. Semua perubahan frontend untuk bug blank putih sudah selesai dan terverifikasi.
