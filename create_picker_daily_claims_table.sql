-- ============================================================================
-- Migration: Real-Time Fair Picker Claims & Atomic Multi-PC Lock
-- Jalankan SQL ini di SQL Editor Supabase VPS (https://light-specialty-cadillac-successful.trycloudflare.com)
-- ============================================================================

-- 1. Tabel counter pembagian harian picker (sistem nilai 0, 1, 2, ...)
CREATE TABLE IF NOT EXISTS public.picker_daily_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date text NOT NULL,            -- Format: YYYY-MM-DD (WIB / Asia/Jakarta)
  shift_key text NOT NULL,            -- 'akmal' | 'rian'
  staff_name text NOT NULL,           -- Nama picker uppercase
  assign_count integer NOT NULL DEFAULT 0,
  last_claimed_by text,               -- Identitas PC/admin yang terakhir klaim
  last_claimed_at timestamptz DEFAULT now(),
  UNIQUE (work_date, shift_key, staff_name)
);

CREATE INDEX IF NOT EXISTS idx_picker_daily_claims_work_date
  ON public.picker_daily_claims (work_date);

-- 2. RLS Policy (sesuai pola tabel VPS Supabase)
ALTER TABLE public.picker_daily_claims ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on picker_daily_claims" ON public.picker_daily_claims;
CREATE POLICY "Allow all on picker_daily_claims"
  ON public.picker_daily_claims
  FOR ALL
  USING (true)
  WITH CHECK (true);

-- 3. Fungsi RPC Atomik untuk mencegah bentrok antar PC (Optimistic Concurrency Control)
CREATE OR REPLACE FUNCTION public.claim_picker_slot(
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
  INSERT INTO public.picker_daily_claims (
    work_date, shift_key, staff_name, assign_count, last_claimed_by, last_claimed_at
  )
  VALUES (
    p_work_date, p_shift_key, UPPER(TRIM(p_staff_name)), 0, NULL, now()
  )
  ON CONFLICT (work_date, shift_key, staff_name) DO NOTHING;

  -- Update atomik: hanya berhasil jika assign_count masih sama dengan p_expected_count
  UPDATE public.picker_daily_claims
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
  FROM public.picker_daily_claims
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

GRANT EXECUTE ON FUNCTION public.claim_picker_slot(text, text, text, text, integer) TO anon, authenticated;

-- 4. Aktifkan Supabase Realtime untuk leader_off_schedules & picker_daily_claims
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.leader_off_schedules;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.picker_daily_claims;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 5. Tabel pengecualian picker harian UNIVERSAL antar semua PC/admin (reset otomatis ganti hari)
CREATE TABLE IF NOT EXISTS public.picker_daily_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date text NOT NULL,            -- Format: YYYY-MM-DD (WIB / Asia/Jakarta)
  shift_key text,                     -- 'akmal' | 'rian' | null
  staff_name text NOT NULL,           -- Nama picker uppercase
  excluded_by text,                   -- Identitas PC/admin yang mengecualikan
  excluded_at timestamptz DEFAULT now(),
  UNIQUE (work_date, staff_name)
);

CREATE INDEX IF NOT EXISTS idx_picker_daily_exclusions_work_date
  ON public.picker_daily_exclusions (work_date);

ALTER TABLE public.picker_daily_exclusions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on picker_daily_exclusions" ON public.picker_daily_exclusions;
CREATE POLICY "Allow all on picker_daily_exclusions"
  ON public.picker_daily_exclusions
  FOR ALL
  USING (true)
  WITH CHECK (true);

ALTER TABLE public.picker_daily_claims REPLICA IDENTITY FULL;
ALTER TABLE public.picker_daily_exclusions REPLICA IDENTITY FULL;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.picker_daily_exclusions;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
