# Panduan Setup Jadwal Picker Gudang Surabaya (kalindosby_*)

Dokumen ini menjelaskan cara membuat tabel jadwal picker **Gudang Surabaya** di
Supabase VPS. Tanpa tabel ini, menu jadwal picker Surabaya akan menampilkan error:

> Jadwal picker Gudang Surabaya belum tersedia: tabel kalindosby_leader_off_schedules
> tidak ditemukan di Supabase VPS. Jalankan file setup_kalindosby_picker_schedule.sql
> di SQL Editor VPS.

## Latar Belakang

Aplikasi memisahkan jadwal picker per gudang agar jadwal Surabaya **tidak menimpa**
jadwal Jakarta:

| Gudang | Tabel jadwal | Tabel counter | Tabel pengecualian | RPC klaim |
|---|---|---|---|---|
| Jakarta | `leader_off_schedules` | `picker_daily_claims` | `picker_daily_exclusions` | `claim_picker_slot` |
| Surabaya | `kalindosby_leader_off_schedules` | `kalindosby_picker_daily_claims` | `kalindosby_picker_daily_exclusions` | `kalindosby_claim_picker_slot` |

Pemetaan ini didefinisikan di [`src/services/pickerScheduleService.ts`](../src/services/pickerScheduleService.ts)
pada konstanta `PICKER_BRANCH_SCOPES`.

### Model shift per gudang

| Gudang | Shift | Tampilan |
|---|---|---|
| Jakarta | 2 shift: `akmal`, `rian` | Dua kolom terpisah + toolbar pilih shift |
| Surabaya | 1 bucket: `surabaya` | Satu daftar datar, label shift disembunyikan |

Surabaya adalah toko baru yang belum memakai pembagian shift. Karena itu
`PICKER_BRANCH_SCOPES.surabaya.shifts` hanya berisi satu entri dengan
`hideLabel: true`, dan helper `isShiftlessBranch()` mengembalikan `true`.

Konsekuensi di kode:

- Modal picker tidak menampilkan toolbar shift, toggle shift, maupun judul kolom.
- Badge shift di form picker hanya menampilkan nama picker, bukan nama shift.
- Semua `shift_key` yang ditulis ke DB dipaksa ke `'surabaya'` lewat
  `coerceShiftKey()`, sehingga baris lama berisi `'akmal'`/`'rian'` tidak
  memunculkan kolom hantu.

File SQL yang harus dijalankan: [`setup_kalindosby_picker_schedule.sql`](../setup_kalindosby_picker_schedule.sql).

---

## Langkah 1 — Buka SQL Editor VPS

1. Buka dashboard Supabase VPS di:
   `https://light-specialty-cadillac-successful.trycloudflare.com`
2. Login sebagai admin/owner project.
3. Masuk ke menu **SQL Editor** (ikon di sidebar kiri).
4. Klik **New query**.

> Catatan: URL VPS memakai Cloudflare Tunnel. Jika tunnel sedang mati, dashboard
> tidak bisa diakses. Pastikan service Supabase di VPS sedang berjalan.

## Langkah 2 — Tempel & Jalankan SQL

1. Buka file [`setup_kalindosby_picker_schedule.sql`](../setup_kalindosby_picker_schedule.sql)
   di editor, lalu **copy seluruh isinya**.
2. Tempel ke SQL Editor VPS.
3. Klik **Run** (atau `Ctrl+Enter`).
4. Pastikan muncul pesan **Success. No rows returned** (atau sejenisnya) tanpa error.

File ini bersifat **idempotent** — aman dijalankan berulang kali. Semua `CREATE TABLE`
memakai `IF NOT EXISTS`, policy memakai `DROP POLICY IF EXISTS` sebelum dibuat ulang,
dan penambahan ke publication dibungkus `EXCEPTION` handler.

Yang dibuat file ini:

1. `kalindosby_leader_off_schedules` — jadwal bulanan (aman bila sudah ada).
2. `kalindosby_picker_daily_claims` — counter pembagian harian picker.
3. `kalindosby_picker_daily_exclusions` — picker yang dikecualikan hari ini.
4. RPC `kalindosby_claim_picker_slot` — klaim atomik antar PC.
5. Realtime publication + `REPLICA IDENTITY FULL` untuk 3 tabel `kalindosby_*`.

## Langkah 3 — Verifikasi di SQL Editor

Jalankan query berikut satu per satu di SQL Editor VPS untuk memastikan semuanya
terbentuk dengan benar.

### 3a. Cek ketiga tabel ada

```sql
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name LIKE 'kalindosby_%'
ORDER BY table_name;
```

Harapan: muncul 3 baris:
`kalindosby_leader_off_schedules`, `kalindosby_picker_daily_claims`,
`kalindosby_picker_daily_exclusions`.

### 3b. Cek kolom tabel claims & exclusions

```sql
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('kalindosby_picker_daily_claims', 'kalindosby_picker_daily_exclusions')
ORDER BY table_name, ordinal_position;
```

Harapan untuk `kalindosby_picker_daily_claims`:
`id, work_date, shift_key, staff_name, assign_count, last_claimed_by, last_claimed_at`.

Harapan untuk `kalindosby_picker_daily_exclusions`:
`id, work_date, shift_key, staff_name, excluded_by, excluded_at`.

### 3c. Cek RPC klaim ada

```sql
SELECT routine_name, routine_type
FROM information_schema.routines
WHERE routine_schema = 'public'
  AND routine_name = 'kalindosby_claim_picker_slot';
```

Harapan: 1 baris `kalindosby_claim_picker_slot` dengan tipe `FUNCTION`.

### 3d. Cek RLS aktif & policy ada

```sql
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename LIKE 'kalindosby_%';

SELECT tablename, policyname
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename LIKE 'kalindosby_%'
ORDER BY tablename;
```

Harapan: `rowsecurity = true` untuk ketiga tabel, dan masing-masing punya policy
`Allow all on ...`.

### 3e. Cek tabel terdaftar di Realtime publication

```sql
SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND tablename LIKE 'kalindosby_%'
ORDER BY tablename;
```

Harapan: muncul ketiga tabel `kalindosby_*`.

### 3f. Cek REPLICA IDENTITY FULL

```sql
SELECT c.relname AS table_name, c.relreplident
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname LIKE 'kalindosby_%'
  AND c.relkind = 'r';
```

Harapan: `relreplident = 'f'` (FULL) untuk ketiga tabel.

### 3g. Uji cepat RPC (opsional, aman)

Surabaya tidak memakai pembagian shift, jadi `shift_key` selalu `'surabaya'`.

```sql
SELECT public.kalindosby_claim_picker_slot(
  to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD'),
  'surabaya',
  'TEST PICKER',
  'SQL-EDITOR-TEST',
  0
);
```

Harapan: mengembalikan JSON `{"ok": true, "new_count": 1, ...}`.

Setelah uji, bersihkan baris uji agar tidak mengganggu data asli:

```sql
DELETE FROM public.kalindosby_picker_daily_claims
WHERE staff_name = 'TEST PICKER';
```

## Langkah 4 — Muat ulang schema cache PostgREST

Agar API langsung mengenali tabel baru tanpa menunggu, jalankan:

```sql
NOTIFY pgrst, 'reload schema';
```

## Langkah 5 — Verifikasi di aplikasi

1. Buka aplikasi Label Flow.
2. Pilih gudang **Gudang Surabaya** (atau login dengan akun tenant `kalindosby`).
3. Buka menu **Jadwal Picker**.
4. Pastikan:
   - Tidak ada lagi pesan error "tabel ... tidak ditemukan".
   - Daftar picker hari ini tampil sebagai **satu daftar datar** tanpa label shift.
   - Toolbar "Shift PC ini" dan tombol kunci shift **tidak muncul**.
   - Tombol klaim picker berfungsi (skor bertambah).
   - Tambah picker harian dan kecualikan picker berfungsi.
   - Pengecualian picker tersinkron antar PC (buka di 2 PC, cek perubahan muncul di keduanya).

---

## Script Python Opsional — Cek Tabel via Anon Key

Jika ingin memverifikasi dari terminal tanpa membuka dashboard, buat file
`scratch/check_kalindosby_tables.py` dengan isi di bawah ini (buat di Code mode).

Script ini hanya **membaca** (SELECT) memakai anon key VPS yang sama dengan aplikasi
(lihat [`src/vpsScheduleClient.ts`](../src/vpsScheduleClient.ts)). Tidak mengubah data.

Cara pakai (dari root project):

```bat
python scratch\check_kalindosby_tables.py
```

Script akan melaporkan untuk setiap tabel `kalindosby_*`:
- `OK` bila tabel ada dan bisa dibaca.
- `MISSING` bila tabel belum dibuat (kode error `42P01` / `PGRST205`).

Jika semua `OK`, berarti Langkah 2 berhasil dan aplikasi siap dipakai.

Isi file `scratch/check_kalindosby_tables.py`:

```python
"""
Cek keberadaan tabel jadwal picker Gudang Surabaya (kalindosby_*) di Supabase VPS.

Script ini HANYA membaca (SELECT) memakai anon key VPS yang sama dengan aplikasi
(lihat src/vpsScheduleClient.ts). Tidak mengubah data apa pun.

Cara pakai (dari root project):
    python scratch\\check_kalindosby_tables.py

Output:
    OK      -> tabel ada dan bisa dibaca
    MISSING -> tabel belum dibuat (jalankan setup_kalindosby_picker_schedule.sql)
"""

import sys

try:
    import httpx
except ImportError:
    print("Modul 'httpx' belum terpasang. Jalankan: pip install httpx")
    sys.exit(1)

VPS_URL = "https://light-specialty-cadillac-successful.trycloudflare.com"
VPS_ANON_KEY = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyAgCiAgICAicm9sZSI6ICJhbm9uIiwKICAgICJpc3MiOiAic3VwYWJhc2UtZGVtbyIsCiAgICAiaWF0IjogMTY0MTc2OTIwMCwKICAgICJleHAiOiAxNzk5NTM1NjAwCn0.dc_X5iR_VP_qT0zsiyj_I_OZ2T9FtRU2BBNWN8Bu4GE"
)

HEADERS = {
    "apikey": VPS_ANON_KEY,
    "Authorization": f"Bearer {VPS_ANON_KEY}",
}

# Tabel yang harus ada setelah setup_kalindosby_picker_schedule.sql dijalankan.
TABLES = [
    "kalindosby_leader_off_schedules",
    "kalindosby_picker_daily_claims",
    "kalindosby_picker_daily_exclusions",
]

# Kode error PostgREST/Postgres yang menandakan tabel belum ada.
MISSING_CODES = {"42P01", "PGRST205"}


def check_table(client: httpx.Client, table: str) -> tuple[str, str]:
    """Kembalikan (status, detail) untuk satu tabel."""
    url = f"{VPS_URL}/rest/v1/{table}"
    params = {"select": "*", "limit": "1"}
    try:
        resp = client.get(url, headers=HEADERS, params=params)
    except Exception as exc:  # noqa: BLE001
        return "ERROR", f"gagal koneksi: {exc}"

    if resp.status_code in (200, 206):
        return "OK", "tabel ada dan bisa dibaca"

    # Coba baca kode error dari body JSON PostgREST.
    code = ""
    message = resp.text.strip()
    try:
        body = resp.json()
        code = str(body.get("code", ""))
        message = str(body.get("message", message))
    except Exception:  # noqa: BLE001
        pass

    if code in MISSING_CODES or "does not exist" in message.lower() or "could not find the table" in message.lower():
        return "MISSING", "tabel belum dibuat"

    return "ERROR", f"HTTP {resp.status_code}: {message}"


def main() -> int:
    print(f"Memeriksa tabel kalindosby_* di: {VPS_URL}\n")
    all_ok = True
    with httpx.Client(timeout=30.0) as client:
        for table in TABLES:
            status, detail = check_table(client, table)
            if status != "OK":
                all_ok = False
            print(f"[{status:7}] {table} - {detail}")

    print()
    if all_ok:
        print("SEMUA OK. Tabel jadwal picker Surabaya sudah siap dipakai aplikasi.")
        return 0

    print("ADA MASALAH. Jalankan setup_kalindosby_picker_schedule.sql di SQL Editor VPS,")
    print("lalu jalankan ulang script ini. Lihat docs/setup_kalindosby_picker_schedule_guide.md.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
```

---

## Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| Dashboard VPS tidak terbuka | Cloudflare Tunnel mati | Nyalakan ulang service Supabase + tunnel di VPS |
| Error `permission denied` saat Run | Login bukan owner project | Login sebagai owner/postgres |
| Aplikasi masih error setelah SQL | Schema cache PostgREST belum reload | Jalankan `NOTIFY pgrst, 'reload schema';` lalu refresh aplikasi |
| Realtime tidak update antar PC | Tabel belum di publication | Ulangi Langkah 2 (bagian realtime) atau cek query 3e |
| RPC error `function does not exist` | RPC gagal dibuat | Cek query 3c, jalankan ulang file SQL |
| Picker Surabaya muncul di kolom terpisah | Baris lama masih menyimpan `shift_key` `'akmal'`/`'rian'` | Jalankan ulang file SQL (bagian 5 menormalkan ke `'surabaya'`) |
