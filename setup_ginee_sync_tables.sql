-- ==============================================================================
-- TABEL RIWAYAT "GINEE API SYNC (BETA)"
-- Jalankan skrip ini di Supabase SQL Editor milik VPS Supabase yang dipakai
-- fitur Ginee API Sync:
--   https://light-specialty-cadillac-successful.trycloudflare.com
--   (Studio -> SQL Editor -> New query -> tempel isi file ini -> Run)
--
-- Nama tabel memakai prefix `ginee_beta_` supaya tidak bentrok dengan tabel
-- Ginee milik project lain di VPS yang sama (ginee_orders, ginee_outbounds,
-- ginee_credentials, ginee_scan_kirim_history).
--
-- Isi tabel:
--   public.ginee_beta_sync_sessions : 1 baris per klik "Sinkronkan Pesanan"
--                                     (mode, filter, total, hasil mapping, batch)
--   public.ginee_beta_sync_orders   : 1 baris per pesanan hasil sinkronisasi
--                                     (di-upsert ulang saat label/batch diproses)
--
-- Aman dijalankan berulang kali (CREATE TABLE IF NOT EXISTS).
-- Sudah terlanjur pakai nama lama (`ginee_sync_*`)? Blok "6. MIGRASI NAMA LAMA"
-- di bagian bawah me-rename tabel + index + constraint + sequence sekaligus.
-- ==============================================================================

-- 1. SESI SINKRONISASI ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ginee_beta_sync_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id      TEXT UNIQUE NOT NULL,              -- id sesi 12 hex dari backend
    mode            TEXT NOT NULL DEFAULT 'live',      -- live | mock
    status_name     TEXT,                              -- filter status Ginee (mis. READY_TO_SHIP)
    date_from       TEXT,                              -- filter tanggal (apa adanya dari form)
    date_to         TEXT,
    gudang_id       TEXT,                              -- UUID gudang untuk filter sku_mappings
    total_orders    INTEGER NOT NULL DEFAULT 0,        -- jumlah pesanan yang tersimpan
    reported_total  INTEGER,                           -- total menurut Ginee (bila dikirim)
    pages_fetched   INTEGER NOT NULL DEFAULT 0,        -- halaman GetOrders yang ditarik
    mapped          INTEGER NOT NULL DEFAULT 0,        -- pesanan yang cocok mapping SKU
    with_rak        INTEGER NOT NULL DEFAULT 0,        -- pesanan yang punya Nomor Rak
    with_tracking   INTEGER NOT NULL DEFAULT 0,        -- pesanan yang punya No. Resi
    sku_map_size    INTEGER NOT NULL DEFAULT 0,        -- jumlah mapping SKU yang dimuat
    status          TEXT NOT NULL DEFAULT 'synced',    -- synced | labeled | batched
    batches         JSONB NOT NULL DEFAULT '[]'::jsonb, -- ringkasan batch label (index, count, pages, order_ids)
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.ginee_beta_sync_sessions IS 'Ginee API Sync (Beta): 1 baris per proses Sinkronkan Pesanan';

-- 2. PESANAN HASIL SINKRONISASI ------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ginee_beta_sync_orders (
    id              BIGSERIAL PRIMARY KEY,
    session_id      TEXT NOT NULL REFERENCES public.ginee_beta_sync_sessions(session_id) ON DELETE CASCADE,
    order_id        TEXT NOT NULL,                     -- orderId Ginee
    order_sn        TEXT,                              -- orderSn / nomor pesanan
    status          TEXT,                              -- status pesanan Ginee
    courier         TEXT,
    shop_name       TEXT,
    tracking_number TEXT,                              -- No. Resi / AWB
    sku             TEXT,                              -- gabungan semua SKU di pesanan ("A, B")
    internal_id     TEXT,                              -- hasil mapping -> custom_id
    rak             TEXT,                              -- hasil mapping -> nomor rak
    qty_total       INTEGER NOT NULL DEFAULT 0,
    mapped          BOOLEAN NOT NULL DEFAULT FALSE,
    batch_index     INTEGER,                           -- diisi setelah "Proses Batch" (1..N)
    raw             JSONB,                             -- objek order hasil normalize_order()
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (session_id, order_id)
);

COMMENT ON TABLE public.ginee_beta_sync_orders IS 'Ginee API Sync (Beta): detail pesanan per sesi sinkronisasi';

-- 3. INDEX ---------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS ginee_beta_sync_sessions_created_idx ON public.ginee_beta_sync_sessions (created_at DESC);
CREATE INDEX IF NOT EXISTS ginee_beta_sync_orders_session_idx ON public.ginee_beta_sync_orders (session_id);
CREATE INDEX IF NOT EXISTS ginee_beta_sync_orders_sn_idx ON public.ginee_beta_sync_orders (order_sn);
CREATE INDEX IF NOT EXISTS ginee_beta_sync_orders_batch_idx ON public.ginee_beta_sync_orders (session_id, batch_index);

-- 4. HAK AKSES (sama seperti tabel lain di project ini) ------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ginee_beta_sync_sessions TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ginee_beta_sync_orders TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.ginee_beta_sync_orders_id_seq TO anon, authenticated, service_role;

-- 5. RLS DIMATIKAN (pola yang sama dengan fix_supabase_permissions_and_users.sql)
ALTER TABLE public.ginee_beta_sync_sessions DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.ginee_beta_sync_orders DISABLE ROW LEVEL SECURITY;

-- 6. MIGRASI NAMA LAMA (ginee_sync_* -> ginee_beta_sync_*) ---------------------
-- Hanya berefek kalau tabel nama lama masih ada; kalau tidak, blok ini no-op.
-- Data ikut pindah karena hanya RENAME (tidak ada salin/hapus baris).
DO $$
DECLARE
    r record;
BEGIN
    IF to_regclass('public.ginee_sync_sessions') IS NOT NULL THEN
        ALTER TABLE public.ginee_sync_sessions RENAME TO ginee_beta_sync_sessions;
    END IF;
    IF to_regclass('public.ginee_sync_orders') IS NOT NULL THEN
        ALTER TABLE public.ginee_sync_orders RENAME TO ginee_beta_sync_orders;
    END IF;

    -- constraint: PK, UNIQUE, FK (index pendukungnya ikut ter-rename otomatis)
    FOR r IN
        SELECT conrelid::regclass AS tbl, conname
        FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace
          AND conname LIKE 'ginee_sync_%'
    LOOP
        EXECUTE format(
            'ALTER TABLE %s RENAME CONSTRAINT %I TO %I',
            r.tbl, r.conname,
            replace(r.conname, 'ginee_sync_', 'ginee_beta_sync_')
        );
    END LOOP;

    -- index yang berdiri sendiri (created_idx, session_idx, sn_idx, batch_idx)
    FOR r IN
        SELECT c.relname
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relkind = 'i'
          AND c.relname LIKE 'ginee_sync_%'
    LOOP
        EXECUTE format(
            'ALTER INDEX public.%I RENAME TO %I',
            r.relname, replace(r.relname, 'ginee_sync_', 'ginee_beta_sync_')
        );
    END LOOP;

    -- sequence BIGSERIAL
    FOR r IN
        SELECT c.relname
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relkind = 'S'
          AND c.relname LIKE 'ginee_sync_%'
    LOOP
        EXECUTE format(
            'ALTER SEQUENCE public.%I RENAME TO %I',
            r.relname, replace(r.relname, 'ginee_sync_', 'ginee_beta_sync_')
        );
    END LOOP;
END $$;

-- 7. RELOAD SCHEMA CACHE POSTGREST (agar REST langsung mengenali tabel baru) --
notify pgrst, 'reload schema';
