-- ============================================================================
-- Migration: Jadwal Picker KHUSUS Gudang Surabaya (tenant kalindosby)
-- Jalankan SQL ini di SQL Editor Supabase VPS
-- (https://light-specialty-cadillac-successful.trycloudflare.com)
--
-- Kenapa terpisah?
--   Tabel leader_off_schedules / picker_daily_claims / picker_daily_exclusions
--   dipakai Gudang Jakarta. Agar jadwal picker Surabaya tidak menimpa Jakarta,
--   aplikasi memakai set tabel kalindosby_* di bawah ini.
--
-- Yang dibuat file ini:
--   1. kalindosby_picker_daily_claims      (counter pembagian harian picker)
--   2. kalindosby_picker_daily_exclusions  (picker yang dikecualikan hari ini)
--   3. RPC kalindosby_claim_picker_slot    (klaim atomik antar PC)
--   4. Realtime publication untuk 3 tabel kalindosby_*
--
-- Catatan: kalindosby_leader_off_schedules (jadwal bulanan) sudah ada di VPS
-- dan dibuat dengan CREATE TABLE IF NOT EXISTS di bawah (aman bila sudah ada).
-- Struktur kolomnya harus sama dengan leader_off_schedules: shift_key,
-- staff_name, tab_key, month_key, senin..minggu.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Tabel jadwal bulanan Surabaya
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.kalindosby_leader_off_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month_key text NOT NULL,                -- Format: YYYY-MM
  tab_key text NOT NULL DEFAULT 'picker', -- 'leader' | 'picker' | ...
  shift_key text NOT NULL DEFAULT 'surabaya', -- 'surabaya' (toko baru, tanpa pembagian shift)
  staff_name text NOT NULL,
  senin text,
  selasa text,
  rabu text,
  kamis text,
  jumat text,
  sabtu text,
  minggu text,
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kalindosby_leader_off_schedules_month
  ON public.kalindosby_leader_off_schedules (month_key, tab_key);

ALTER TABLE public.kalindosby_leader_off_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on kalindosby_leader_off_schedules" ON public.kalindosby_leader_off_schedules;
CREATE POLICY "Allow all on kalindosby_leader_off_schedules"
  ON public.kalindosby_leader_off_schedules
  FOR ALL
  USING (true)
  WITH CHECK (true);


-- ----------------------------------------------------------------------------
-- 1. Tabel counter pembagian harian picker Surabaya (nilai 0, 1, 2, ...)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.kalindosby_picker_daily_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date text NOT NULL,            -- Format: YYYY-MM-DD (WIB / Asia/Jakarta)
  shift_key text NOT NULL,            -- 'surabaya' (satu bucket; dulu 'akmal' | 'rian')
  staff_name text NOT NULL,           -- Nama picker uppercase
  assign_count integer NOT NULL DEFAULT 0,
  last_claimed_by text,               -- Identitas PC/admin yang terakhir klaim
  last_claimed_at timestamptz DEFAULT now(),
  UNIQUE (work_date, shift_key, staff_name)
);

CREATE INDEX IF NOT EXISTS idx_kalindosby_picker_daily_claims_work_date
  ON public.kalindosby_picker_daily_claims (work_date);

ALTER TABLE public.kalindosby_picker_daily_claims ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on kalindosby_picker_daily_claims" ON public.kalindosby_picker_daily_claims;
CREATE POLICY "Allow all on kalindosby_picker_daily_claims"
  ON public.kalindosby_picker_daily_claims
  FOR ALL
  USING (true)
  WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- 2. Tabel pengecualian picker harian Surabaya (sinkron antar PC/admin)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.kalindosby_picker_daily_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date text NOT NULL,            -- Format: YYYY-MM-DD (WIB / Asia/Jakarta)
  shift_key text,                     -- 'surabaya' | null
  staff_name text NOT NULL,           -- Nama picker uppercase
  excluded_by text,                   -- Identitas PC/admin yang mengecualikan
  excluded_at timestamptz DEFAULT now(),
  UNIQUE (work_date, staff_name)
);

CREATE INDEX IF NOT EXISTS idx_kalindosby_picker_daily_exclusions_work_date
  ON public.kalindosby_picker_daily_exclusions (work_date);

ALTER TABLE public.kalindosby_picker_daily_exclusions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on kalindosby_picker_daily_exclusions" ON public.kalindosby_picker_daily_exclusions;
CREATE POLICY "Allow all on kalindosby_picker_daily_exclusions"
  ON public.kalindosby_picker_daily_exclusions
  FOR ALL
  USING (true)
  WITH CHECK (true);


-- ----------------------------------------------------------------------------
-- 3. RPC atomik klaim picker Surabaya (mencegah bentrok antar PC)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kalindosby_claim_picker_slot(
  p_work_date text,
  p_shift_key text,
  p_staff_name text,
  p_claimed_by text,
  p_expected_count integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_new_count integer;
  v_cur_count integer;
  v_cur_by text;
BEGIN
  -- Pastikan baris untuk hari + shift + picker tersedia dengan nilai awal 0
  INSERT INTO public.kalindosby_picker_daily_claims (
    work_date, shift_key, staff_name, assign_count, last_claimed_by, last_claimed_at
  )
  VALUES (
    p_work_date, p_shift_key, UPPER(TRIM(p_staff_name)), 0, NULL, now()
  )
  ON CONFLICT (work_date, shift_key, staff_name) DO NOTHING;

  -- Update atomik: hanya berhasil jika assign_count masih sama dengan p_expected_count
  UPDATE public.kalindosby_picker_daily_claims
  SET
    assign_count = assign_count + 1,
    last_claimed_by = p_claimed_by,
    last_claimed_at = now()
  WHERE work_date = p_work_date
    AND shift_key = p_shift_key
    AND staff_name = UPPER(TRIM(p_staff_name))
    AND assign_count = p_expected_count
  RETURNING assign_count INTO v_new_count;

  IF v_new_count IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'new_count', v_new_count,
      'current_count', v_new_count,
      'claimed_by', p_claimed_by
    );
  END IF;

  -- Gagal karena sudah diklaim PC/admin lain di detik yang sama
  SELECT assign_count, last_claimed_by
  INTO v_cur_count, v_cur_by
  FROM public.kalindosby_picker_daily_claims
  WHERE work_date = p_work_date
    AND shift_key = p_shift_key
    AND staff_name = UPPER(TRIM(p_staff_name));

  RETURN jsonb_build_object(
    'ok', false,
    'new_count', COALESCE(v_cur_count, p_expected_count),
    'current_count', COALESCE(v_cur_count, p_expected_count),
    'claimed_by', v_cur_by
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.kalindosby_claim_picker_slot(text, text, text, text, integer) TO anon, authenticated;


-- ----------------------------------------------------------------------------
-- 4. Realtime + replica identity agar semua PC Surabaya ikut ter-update
-- ----------------------------------------------------------------------------
ALTER TABLE public.kalindosby_picker_daily_claims REPLICA IDENTITY FULL;
ALTER TABLE public.kalindosby_picker_daily_exclusions REPLICA IDENTITY FULL;
ALTER TABLE public.kalindosby_leader_off_schedules REPLICA IDENTITY FULL;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.kalindosby_leader_off_schedules;
EXCEPTION
  WHEN duplicate_object OR undefined_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.kalindosby_picker_daily_claims;
EXCEPTION
  WHEN duplicate_object OR undefined_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.kalindosby_picker_daily_exclusions;
EXCEPTION
  WHEN duplicate_object OR undefined_object THEN NULL;
END $$;

-- ----------------------------------------------------------------------------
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
-- ----------------------------------------------------------------------------
-- SELECT table_name FROM information_schema.tables
--  WHERE table_schema = 'public' AND table_name LIKE 'kalindosby_%'
--  ORDER BY table_name;
