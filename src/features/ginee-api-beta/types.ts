/**
 * Tipe data fitur "Ginee API Sync (Beta)".
 * Semua tipe di sini hanya dipakai oleh folder src/features/ginee-api-beta.
 */

export type JobLevel = 'info' | 'warn' | 'error' | 'ok' | string;

export interface JobLog {
    t: string;
    level: JobLevel;
    msg: string;
}

export interface Job {
    id: string;
    kind: string;
    session_id: string | null;
    status: 'queued' | 'running' | 'done' | 'error';
    progress: number;
    stage: string;
    logs: JobLog[];
    result: any;
    error: string | null;
}

export interface GineeStatus {
    configured: boolean;
    access_key: string;
    secret_key_set: boolean;
    base_url: string;
    auth_mode: string;
    auth_modes_supported: string[];
    api_style?: string;
    api_version: string;
    paths: {
        get_orders: string;
        batch_get?: string;
        print_awb: string;
        print_fast_awb: string;
    };
    print_document_type?: string;
    print_fast_document_type?: string;
    page_size: number;
    batch_get_chunk?: number;
    label_chunk_size: number;
    /** Sesi dashboard Ginee (erp.ginee.com) — dipakai cetak label Shopee. */
    dashboard?: {
        configured: boolean;
        base_url: string;
        print_path: string;
        token_set: boolean;
        token_preview: string;
        chunk_size: number;
        env: string;
    };
    notes: string[];
}

export interface DiagnoseResult {
    probed: boolean;
    current_auth_mode?: string;
    base_url?: string;
    path?: string;
    suggested_auth_mode?: string | null;
    hint?: string;
    message?: string;
    results?: Array<{
        auth_mode: string;
        http_status: number | null;
        ok: boolean;
        sample: string;
    }>;
}

export interface GineeOrderItem {
    sku: string;
    name: string;
    qty: number;
}

export interface GineeOrder {
    orderId: string;
    orderSn: string;
    trackingNumber: string;
    courier: string;
    shopName: string;
    status: string;
    note: string;
    items: GineeOrderItem[];
    internal_ids: string[];
    rak_list: string[];
    internal_id: string;
    rak: string;
    skus: string;
    qty_total: number;
    mapped: boolean;
    /** SHOPEE_ID / TIKTOK_ID / ... (OMS V3: channelId) */
    channel?: string;
    /** No. pesanan marketplace (OMS V3: externalOrderSn) */
    externalOrderSn?: string;
    /** No. paket Ginee (OFG...) */
    packageId?: string;
    /** PRINTED / NOT_PRINTED (OMS V3: printInfo.labelPrintStatus) */
    labelPrintStatus?: string;
    /** Waktu cetak label terakhir (ISO) */
    labelPrintTime?: string;
}

export interface SyncOrdersResult {
    session_id: string;
    mode: string;
    total: number;
    reported_total: number | null;
    pages_fetched: number;
    mapped: number;
    with_rak: number;
    with_tracking: number;
    sku_map_size: number;
    orders: GineeOrder[];
}

export interface FetchLabelsResult {
    session_id: string;
    mode: string;
    chunks: number;
    chunk_size: number;
    orders_covered: number;
    /**
     * Jumlah order Shopee yang dialihkan otomatis ke sesi dashboard Ginee
     * (hanya terisi bila GINEE_DASHBOARD_TOKEN sudah diset).
     */
    dashboard_orders?: number;
    total_pdf_urls: number;
    /** Jumlah order yang ditolak Ginee saat cetak label (mis. template custom). */
    failed_count?: number;
    failed_orders?: Array<{ orderId: string; reason: string }>;
    /** Saran perbaikan dari backend (kosong bila tidak ada). */
    hint?: string;
    details: Array<{
        index: number;
        count: number;
        pdf_urls: number;
        labeled?: number;
        failed?: number;
        source: string;
    }>;
}

/**
 * Hasil upload PDF label manual (dicetak dari dashboard Ginee) untuk order yang
 * ditolak API cetak Ginee (mis. semua order Shopee). Halaman label dicocokkan
 * ke pesanan sesi lewat teks halaman lalu ikut digabung di "Proses & Buat Batch".
 */
export interface ManualLabelsResult {
    session_id: string;
    filename: string;
    matched_orders: number;
    pages_matched: number;
    unmatched_pages: number;
    warnings: string[];
    orders: Array<{ orderId: string; orderSn: string; trackingNumber: string; pages: number }>;
}

/**
 * Hasil cetak label lewat sesi dashboard Ginee (erp.ginee.com) — jalur order
 * Shopee yang ditolak Open API. Bentuk respons sama dengan FetchLabelsResult.
 */
export type DashboardLabelsResult = FetchLabelsResult;

export interface BatchFile {
    index: number;
    /** Nama batch (mis. nama sheet Excel "Batch 1 (50 Resi - 72 SKU)"). */
    name?: string;
    filename: string;
    count: number;
    pages: number;
    start_no: number;
    end_no: number;
    rak_from: string;
    rak_to: string;
    order_sns: string[];
    trackings: string[];
    url: string;
}

export interface ProcessBatchesResult {
    session_id: string;
    mode: string;
    batch_size: number;
    /** "excel" = kelompok batch dari import Excel (tanpa potong N resi);
     *  "size" = potong N resi per file sesuai "Resi per File Batch". */
    batch_mode?: string;
    total_selected: number;
    total_orders_in_batches: number;
    total_batches: number;
    total_pages: number;
    missing_label_count: number;
    missing_label_orders: Array<{ orderSn: string; trackingNumber: string; skus: string; reason?: string }>;
    /** Saran perbaikan dari backend bila Ginee menolak cetak label (mis. template custom). */
    missing_label_hint?: string;
    unmatched_pages: number;
    warnings: string[];
    batches: BatchFile[];
    zip_url: string;
    zip_name: string;
}

export interface SyncOrdersPayload {
    mode: 'live' | 'mock';
    status: string;
    date_from?: string;
    date_to?: string;
    gudang_id?: string;
    max_orders: number;
    mock_count?: number;
    page_size?: number;
}

/** Satu baris laporan hasil pencarian (per nomor yang dicari). */
export interface LookupRow {
    keyword: string;
    matched_by: string;
    /** Nama batch import Excel (kosong bila pencarian dari tempelan manual). */
    batch?: string;
    orderId: string;
    orderSn: string;
    trackingNumber: string;
    courier: string;
    shopName: string;
    channel: string;
    status: string;
    labelPrintStatus: string;
    labelPrintTime: string;
    rak: string;
    internal_id: string;
    skus: string;
    qty_total: number;
    mapped: boolean;
}

/** Satu batch dari import Excel: nama sheet + nomor di kolom A (mulai baris 2). */
export interface LookupBatchGroup {
    name: string;
    number?: number | null;
    keywords: string[];
}

/** Ringkasan pencarian per batch import Excel. */
export interface LookupBatchSummary {
    name: string;
    number?: number | null;
    total: number;
    found: number;
    not_found: string[];
}

export interface LookupOrdersResult extends SyncOrdersResult {
    scanned_orders: number;
    keywords_total: number;
    /** Jumlah nomor yang ketemu (satu baris hasil per nomor). */
    keywords_found?: number;
    matched_count: number;
    /** Status yang benar-benar dipakai saat menyisir (mis. ALL setelah fallback). */
    status_used: string;
    /** True bila otomatis disisir ulang dengan Semua Status karena masih ada yang belum ketemu. */
    status_fallback: boolean;
    /** live = disisir langsung; index = dari index lokal (diverifikasi live);
     *  index+live = sebagian dari index lalu sisanya disisir; mock = simulasi. */
    lookup_source?: string;
    /** Umur data index (detik) saat lookup memakai index; null bila tidak dipakai. */
    index_age_seconds?: number | null;
    /** Jumlah nomor yang ketemu lewat index lokal. */
    index_hits?: number;
    results: LookupRow[];
    /** Nomor yang penyisirannya selesai dan memang tidak ada di Ginee. */
    not_found: string[];
    /** Nomor yang belum sempat tersisir tuntas (batas waktu / batas pesanan):
     *  belum tentu tidak ada — jangan ditampilkan sebagai "tidak ditemukan". */
    unverified?: string[];
    budget_exceeded?: boolean;
    budget_seconds?: number;
    search_complete?: boolean;
    /** Ringkasan per batch import Excel (bila lookup memakai `batches`). */
    batch_summary?: LookupBatchSummary[];
    auto_labels: boolean;
    label_error: string;
    label_result: FetchLabelsResult | null;
    batch_result: ProcessBatchesResult | null;
}

export interface LookupOrdersPayload {
    keywords?: string[];
    raw_text?: string;
    /** Batch import Excel: nomornya ikut dicari + jadi kelompok file PDF. */
    batches?: LookupBatchGroup[];
    mode: 'live' | 'mock';
    status?: string;
    date_from?: string;
    date_to?: string;
    gudang_id?: string;
    max_orders?: number;
    /** Cari kandidat di index lokal dulu (instan) lalu verifikasi live. Default true. */
    use_index?: boolean;
    /** Batas waktu pencarian live (detik). 0 = tanpa batas. */
    time_budget_seconds?: number;
    auto_labels?: boolean;
    batch_size?: number;
    chunk_size?: number;
}

/** Ringkasan index pesanan aktif (GET /index/status) untuk bar status UI. */
export interface IndexStatus {
    enabled: boolean;
    worker_running: boolean;
    total: number;
    active: number;
    missing: number;
    by_status: Record<string, number>;
    moved_by_status: Record<string, number>;
    last_update: number | null;
    last_run: number | null;
    last_run_ago: number | null;
    last_mode: string | null;
    last_duration: number | null;
    next_run_in: number | null;
    runs: number;
    error: string;
    size_bytes?: number;
    intervals?: {
        fast_seconds: number;
        full_seconds: number;
        window_hours: number;
        retention_days: number;
    };
}
