// One-off: insert shift_key normalization block into setup_kalindosby_picker_schedule.sql
// Preserves CRLF line endings and UTF-8 without BOM.
const fs = require('fs');
const path = 'setup_kalindosby_picker_schedule.sql';

const raw = fs.readFileSync(path, 'utf8');
const text = raw.replace(/\r\n/g, '\n');

const anchor = `-- ----------------------------------------------------------------------------
-- 5. Cek cepat setelah dijalankan
-- ----------------------------------------------------------------------------`;

if (!text.includes(anchor)) {
  console.error('ANCHOR NOT FOUND');
  process.exit(1);
}

if (text.includes('5. Normalisasi shift_key')) {
  console.log('ALREADY PATCHED');
  process.exit(0);
}

const block = `-- ----------------------------------------------------------------------------
-- 5. Normalisasi shift_key lama Surabaya -> 'surabaya'
-- ----------------------------------------------------------------------------
-- Surabaya tidak memakai pembagian shift. Baris lama bisa masih menyimpan
-- 'akmal' / 'rian' (sisa salinan dari tabel Jakarta). Satukan ke satu bucket
-- agar picker tidak muncul sebagai kolom hantu di UI.
--
-- Catatan: kalindosby_picker_daily_claims punya UNIQUE (work_date, shift_key,
-- staff_name). Bila satu picker punya baris 'akmal' DAN 'rian' di tanggal yang
-- sama, UPDATE langsung akan bentrok. Karena itu tiap grup disatukan dulu:
-- satu baris jadi 'surabaya', assign_count dijumlahkan, sisanya dihapus.

DO $$
DECLARE
  v_target text := 'surabaya';
BEGIN
  -- 5a. Jadwal bulanan: semua baris picker Surabaya jadi satu shift
  UPDATE public.kalindosby_leader_off_schedules
     SET shift_key = v_target
   WHERE shift_key IS DISTINCT FROM v_target;

  -- 5b-1. Pastikan tiap grup (work_date, staff_name) punya satu baris target.
  --       Bila belum ada, pilih satu baris lama (skor terbesar) dan ubah ke target.
  UPDATE public.kalindosby_picker_daily_claims c
     SET shift_key = v_target
   WHERE c.shift_key <> v_target
     AND NOT EXISTS (
       SELECT 1 FROM public.kalindosby_picker_daily_claims t
        WHERE t.work_date = c.work_date
          AND t.staff_name = c.staff_name
          AND t.shift_key = v_target
     )
     AND c.id = (
       SELECT c2.id FROM public.kalindosby_picker_daily_claims c2
        WHERE c2.work_date = c.work_date
          AND c2.staff_name = c.staff_name
          AND c2.shift_key <> v_target
        ORDER BY c2.assign_count DESC, c2.last_claimed_at DESC NULLS LAST
        LIMIT 1
     );

  -- 5b-2. Jumlahkan skor ke baris target, lalu hapus baris lama yang tersisa
  WITH agg AS (
    SELECT work_date,
           staff_name,
           SUM(assign_count) AS total_count,
           (ARRAY_AGG(last_claimed_by ORDER BY last_claimed_at DESC NULLS LAST))[1] AS last_by,
           MAX(last_claimed_at) AS last_at
      FROM public.kalindosby_picker_daily_claims
     GROUP BY work_date, staff_name
  )
  UPDATE public.kalindosby_picker_daily_claims c
     SET assign_count = agg.total_count,
         last_claimed_by = agg.last_by,
         last_claimed_at = agg.last_at
    FROM agg
   WHERE c.work_date = agg.work_date
     AND c.staff_name = agg.staff_name
     AND c.shift_key = v_target;

  DELETE FROM public.kalindosby_picker_daily_claims
   WHERE shift_key <> v_target;

  -- 5c. Pengecualian harian: shift_key tidak dipakai untuk filter, cukup dirapikan
  UPDATE public.kalindosby_picker_daily_exclusions
     SET shift_key = v_target
   WHERE shift_key IS NOT NULL
     AND shift_key IS DISTINCT FROM v_target;
END $$;

-- ----------------------------------------------------------------------------
-- 6. Cek cepat setelah dijalankan
-- ----------------------------------------------------------------------------`;

const next = text.replace(anchor, block);
fs.writeFileSync(path, next.replace(/\n/g, '\r\n'), 'utf8');
console.log('PATCHED');
