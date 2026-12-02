-- ============================================================
-- Setup Cloudflare R2 History Archival & 90-Day Retention
-- Opsional: jalankan di Supabase SQL Editor untuk metadata R2
-- dan pembersihan otomatis data > 90 hari via pg_cron.
-- ============================================================

-- 1. Tambah kolom tracking R2 di tabel riwayat
ALTER TABLE IF EXISTS public.label_process_history
    ADD COLUMN IF NOT EXISTS r2_files JSONB DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS r2_status TEXT DEFAULT NULL;

-- 2. Index created_at agar query 90 hari terakhir & auto-delete cepat
CREATE INDEX IF NOT EXISTS idx_label_process_history_created_at
    ON public.label_process_history (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_label_process_history_tenant_created_at
    ON public.label_process_history (tenant_id, created_at DESC);

-- 3. Fungsi cleanup data riwayat > 90 hari (3 bulan)
CREATE OR REPLACE FUNCTION public.cleanup_old_label_history_90d()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    deleted_count INTEGER := 0;
BEGIN
    DELETE FROM public.label_process_history
    WHERE created_at < (NOW() - INTERVAL '90 days');

    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$$;

-- 4. Jadwalkan pg_cron harian jam 19:00 UTC (02:00 WIB) jika ekstensi pg_cron aktif
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule('cleanup-label-history-90d')
        WHERE EXISTS (
            SELECT 1 FROM cron.job WHERE jobname = 'cleanup-label-history-90d'
        );

        PERFORM cron.schedule(
            'cleanup-label-history-90d',
            '0 19 * * *',
            'SELECT public.cleanup_old_label_history_90d();'
        );
    END IF;
EXCEPTION
    WHEN OTHERS THEN
        NULL;
END $$;
