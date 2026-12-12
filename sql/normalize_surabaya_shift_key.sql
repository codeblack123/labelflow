-- ============================================================
-- Normalisasi shift_key Surabaya: 'akmal'/'rian' -> 'surabaya'
-- Jalankan di SQL Editor Supabase VPS.
-- Aman dijalankan berulang (idempoten).
-- ============================================================

BEGIN;

-- 1. Jadwal: pastikan semua baris picker Surabaya memakai 'surabaya'
UPDATE public.kalindosby_leader_off_schedules
SET shift_key = 'surabaya',
    updated_at = now()
WHERE shift_key IS DISTINCT FROM 'surabaya';

-- 2. Klaim harian: gabungkan baris lama ke satu bucket 'surabaya'
--    2a. Pindahkan shift_key lama ke 'surabaya' hanya jika belum ada
--        baris 'surabaya' untuk (work_date, staff_name) yang sama.
UPDATE public.kalindosby_picker_daily_claims c
SET shift_key = 'surabaya'
WHERE c.shift_key IS DISTINCT FROM 'surabaya'
  AND NOT EXISTS (
    SELECT 1
    FROM public.kalindosby_picker_daily_claims d
    WHERE d.work_date = c.work_date
      AND d.staff_name = c.staff_name
      AND d.shift_key = 'surabaya'
  );

--    2b. Sisa baris lama yang bentrok: jumlahkan assign_count ke baris
--        'surabaya' yang sudah ada, ambil last_claimed_at terbaru.
WITH agg AS (
  SELECT work_date,
         staff_name,
         SUM(assign_count) AS total_count,
         MAX(last_claimed_at) AS latest_claim,
         (ARRAY_AGG(last_claimed_by ORDER BY last_claimed_at DESC NULLS LAST))[1] AS latest_by
  FROM public.kalindosby_picker_daily_claims
  WHERE shift_key IS DISTINCT FROM 'surabaya'
  GROUP BY work_date, staff_name
)
UPDATE public.kalindosby_picker_daily_claims t
SET assign_count = t.assign_count + agg.total_count,
    last_claimed_at = GREATEST(t.last_claimed_at, agg.latest_claim),
    last_claimed_by = COALESCE(agg.latest_by, t.last_claimed_by)
FROM agg
WHERE t.work_date = agg.work_date
  AND t.staff_name = agg.staff_name
  AND t.shift_key = 'surabaya';

--    2c. Hapus baris lama yang sudah digabung.
DELETE FROM public.kalindosby_picker_daily_claims
WHERE shift_key IS DISTINCT FROM 'surabaya';

-- 3. Pengecualian: satu bucket 'surabaya'
UPDATE public.kalindosby_picker_daily_exclusions e
SET shift_key = 'surabaya'
WHERE e.shift_key IS DISTINCT FROM 'surabaya'
  AND NOT EXISTS (
    SELECT 1
    FROM public.kalindosby_picker_daily_exclusions x
    WHERE x.work_date = e.work_date
      AND x.staff_name = e.staff_name
      AND x.shift_key = 'surabaya'
  );

DELETE FROM public.kalindosby_picker_daily_exclusions
WHERE shift_key IS DISTINCT FROM 'surabaya';

COMMIT;

-- 4. Verifikasi
SELECT 'schedules' AS tabel, shift_key, COUNT(*) AS jumlah
FROM public.kalindosby_leader_off_schedules
GROUP BY shift_key
UNION ALL
SELECT 'claims', shift_key, COUNT(*)
FROM public.kalindosby_picker_daily_claims
GROUP BY shift_key
UNION ALL
SELECT 'exclusions', shift_key, COUNT(*)
FROM public.kalindosby_picker_daily_exclusions
GROUP BY shift_key
ORDER BY tabel, shift_key;

-- 5. Cek total assign per picker (harus sama dengan sebelum normalisasi)
SELECT staff_name, SUM(assign_count) AS total_assign
FROM public.kalindosby_picker_daily_claims
WHERE work_date = to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD')
GROUP BY staff_name
ORDER BY staff_name;

NOTIFY pgrst, 'reload schema';
