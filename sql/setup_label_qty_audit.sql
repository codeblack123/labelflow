-- ============================================================================
-- Rekonsiliasi Qty Excel vs PDF Asli (penutup celah inflasi qty)
-- ============================================================================
-- Latar belakang: /process-labels menjumlahkan qty per MSKU per ID Pesanan
-- dari file Excel. Excel bisa diedit staf, jadi qty di dalamnya tidak bisa
-- dipercaya. Tabel ini menyimpan hasil pembandingan terhadap tabel produk di
-- PDF resi asli, sehingga setiap penyimpangan punya jejak forensik.
--
-- Jalankan sekali di Supabase SQL editor.
-- ============================================================================

-- 1. Tabel audit -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.label_qty_audit (
    id              BIGSERIAL PRIMARY KEY,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    tenant_id       TEXT,
    gudang_id      TEXT,
    username        TEXT,
    picker_name     TEXT,
    excel_filename  TEXT,
    order_id        TEXT NOT NULL,
    sku             TEXT NOT NULL,
    excel_qty       INTEGER NOT NULL,
    pdf_qty         INTEGER,
    status          TEXT NOT NULL,
    mode            TEXT NOT NULL,
    reason          TEXT,
    page_index      INTEGER
);

COMMENT ON TABLE public.label_qty_audit IS
    'Jejak hasil rekonsiliasi qty Excel vs tabel produk PDF asli. status: match | excel_gt_pdf | excel_lt_pdf | sku_missing_in_pdf | sku_missing_in_excel | pdf_unparsed';
COMMENT ON COLUMN public.label_qty_audit.pdf_qty IS
    'NULL bila tabel produk PDF tidak berhasil diparse untuk order ini';
COMMENT ON COLUMN public.label_qty_audit.mode IS
    'Mode rekonsiliasi saat baris dicatat: off | audit | enforce';

CREATE INDEX IF NOT EXISTS idx_label_qty_audit_created_at
    ON public.label_qty_audit (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_label_qty_audit_order_id
    ON public.label_qty_audit (order_id);

CREATE INDEX IF NOT EXISTS idx_label_qty_audit_status
    ON public.label_qty_audit (status);

CREATE INDEX IF NOT EXISTS idx_label_qty_audit_gudang
    ON public.label_qty_audit (gudang_id, created_at DESC);

-- 2. Feature flag mode rekonsiliasi -----------------------------------------
-- Nilai disimpan di kolom feature_key agar memakai infrastruktur
-- toolkit_feature_locks yang sudah ada (dibaca lewat get_toolkit_features()).
--   qty_reconciliation_mode_off     -> perilaku lama, tanpa cek
--   qty_reconciliation_mode_audit   -> catat + warning, label tetap dibuat
--   qty_reconciliation_mode_enforce -> blokir bila qty Excel > qty PDF
-- Bila tidak ada baris yang aktif, backend memakai default 'enforce'.
INSERT INTO public.toolkit_feature_locks (feature_key, is_locked)
SELECT 'qty_reconciliation_mode_enforce', true
WHERE NOT EXISTS (
    SELECT 1 FROM public.toolkit_feature_locks
    WHERE feature_key IN (
        'qty_reconciliation_mode_off',
        'qty_reconciliation_mode_audit',
        'qty_reconciliation_mode_enforce'
    )
);

-- 3. Verifikasi --------------------------------------------------------------
-- SELECT feature_key, is_locked FROM public.toolkit_feature_locks
--  WHERE feature_key LIKE 'qty_reconciliation_mode%';
-- SELECT * FROM public.label_qty_audit ORDER BY created_at DESC LIMIT 50;
