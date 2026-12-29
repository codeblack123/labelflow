/**
 * "Ginee API Sync (Beta)" — UI TERISOLASI.
 *
 * Alur: filter -> Sinkronkan Pesanan (Ginee GetOrders V3 /openapi/v3/oms/order/list
 *         + GetOrder V3 batch-get untuk SKU & resi; atau mode simulasi)
 *       -> validasi & pilih resi -> Ambil Label AWB (PrintFastAWB V3 dulu, fallback PrintAWB V3)
 *       -> Proses & Buat Batch (N resi per PDF, urut Zona/Nomor Rak) -> ZIP.
 *
 * Jalur kedua: "Cari & Ambil Label dari Daftar No. Pesanan / No. Resi" (job
 * lookup-orders) — tempel daftar No. Pesanan marketplace dan/atau No. Resi
 * (AWB), satu per baris atau dipisah koma, satuan atau massal, ATAU import
 * file Excel: setiap sheet yang namanya mengandung "Batch N" (mis. "Batch 1
 * (50 Resi - 72 SKU)") dibaca kolom A mulai baris 2 (A1 = judul kolom) menjadi
 * satu batch pencarian. Batch Excel itu sekaligus jadi pengelompokan file PDF
 * ("Resi per File Batch" diabaikan) dan dilaporkan per batch di hasil. Pencarian
 * berhenti lebih awal begitu semua nomor ketemu dan dibatasi "Batas waktu cari"
 * — nomor yang belum tersisir tuntas ditampilkan "belum terverifikasi" (bukan
 * "tidak ditemukan") supaya data yang ada tidak pernah diklaim hilang. Hasilnya
 * menampilkan status Ginee + status cetak label (Sudah / Belum dicetak) per
 * nomor, dan dengan centang "Langsung ambil label PDF" sekaligus mencetak label
 * + membuat batch PDF/ZIP lewat sesi baru (tombol Ambil Label / Proses Batch
 * tetap bisa dipakai). Status disisir memakai nilai asli Ginee (READY_TO_SHIP,
 * PAID, SHIPPING, PENDING_PAYMENT, CANCELLED, ALL); bila masih ada nomor yang
 * belum ketemu, backend otomatis menyisir ulang dengan ALL. Pesanan yang belum
 * diproses (PAID / belum ada No. Resi) dilewati saat cetak label otomatis dan
 * dilaporkan lewat `label_error`.
 *
 * Semua state ada di komponen ini; tidak ada file lain di aplikasi yang
 * bergantung padanya selain pendaftaran satu entri menu di App.tsx.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
    FiAlertTriangle,
    FiCheckCircle,
    FiCloud,
    FiDownload,
    FiEye,
    FiFileText,
    FiPlay,
    FiPrinter,
    FiRefreshCw,
    FiSearch,
    FiTrash2,
    FiUpload,
    FiWifi,
    FiXCircle,
} from 'react-icons/fi';
import { absBetaUrl, gineeBetaApi, waitForJob } from './gineeBetaApi';
import type {
    BatchFile,
    DashboardLabelsResult,
    GineeOrder,
    GineeStatus,
    IndexStatus,
    Job,
    JobLog,
    LookupOrdersResult,
    LookupRow,
    ManualLabelsResult,
    ProcessBatchesResult,
    SyncOrdersResult,
} from './types';

export interface GineeApiSyncBetaProps {
    showToast?: (message: string) => void;
    activeWarehouseId?: string | null;
}

const MAX_ROWS_RENDERED = 500;

/**
 * Satu batch hasil import Excel: nama sheet (mis. "Batch 1 (50 Resi - 72 SKU)")
 * + nomor yang diambil dari kolom A mulai baris 2 (A1 = judul kolom).
 */
interface ImportedBatch {
    name: string;
    number: number | null;
    keywords: string[];
}

/** Nama sheet yang mengandung "Batch <angka>" (toleran salah ketik "Bacth"). */
const BATCH_SHEET_RE = /ba[ct]{2}h\s*(\d+)/i;

/** Ambil nomor di kolom A mulai baris 2 dari satu sheet (A1 = judul kolom). */
const readSheetNumbers = (ws: XLSX.WorkSheet): string[] => {
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: false, defval: '' });
    const out: string[] = [];
    const seen = new Set<string>();
    for (let i = 1; i < rows.length; i += 1) {
        const row = rows[i];
        const cell = Array.isArray(row) ? row[0] : '';
        const value = String(cell ?? '').trim();
        if (!value) continue;
        const norm = value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        if (norm.length < 4 || seen.has(norm)) continue;
        seen.add(norm);
        out.push(value);
    }
    return out;
};

const todayStr = (): string => new Date().toLocaleDateString('sv-SE');

const fmt = (n: number | null | undefined): string =>
    typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('id-ID') : '-';

/** "12 dtk lalu" / "3 mnt lalu" / "2 jam lalu" untuk umur index pesanan. */
const fmtAgo = (seconds: number | null | undefined): string => {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '-';
    if (seconds < 10) return 'baru saja';
    if (seconds < 120) return `${Math.round(seconds)} dtk lalu`;
    if (seconds < 7200) return `${Math.round(seconds / 60)} mnt lalu`;
    return `${Math.round(seconds / 3600)} jam lalu`;
};

const levelClass = (level: JobLog['level']): string => {
    if (level === 'error') return 'text-rose-300';
    if (level === 'warn') return 'text-amber-300';
    if (level === 'ok') return 'text-emerald-300';
    return 'text-slate-300';
};

export const GineeApiSyncBeta: React.FC<GineeApiSyncBetaProps> = ({
    showToast,
    activeWarehouseId,
}) => {
    const notify = useCallback(
        (msg: string) => {
            if (showToast) showToast(msg);
        },
        [showToast],
    );

    // ------------------------------------------------------------------
    // Status koneksi
    // ------------------------------------------------------------------
    const [status, setStatus] = useState<GineeStatus | null>(null);
    const [statusError, setStatusError] = useState<string>('');
    const [diagnosing, setDiagnosing] = useState(false);
    const [diagnoseNote, setDiagnoseNote] = useState<string>('');

    const refreshStatus = useCallback(async () => {
        setStatusError('');
        try {
            setStatus(await gineeBetaApi.status());
        } catch (err: any) {
            setStatus(null);
            setStatusError(String(err?.message || err));
        }
    }, []);

    useEffect(() => {
        void refreshStatus();
    }, [refreshStatus]);

    // ------------------------------------------------------------------
    // Filter
    // ------------------------------------------------------------------
    const [mode, setMode] = useState<'live' | 'mock'>('live');
    const [orderStatus, setOrderStatus] = useState('READY_TO_SHIP');
    const [dateFrom, setDateFrom] = useState(todayStr());
    const [dateTo, setDateTo] = useState(todayStr());
    const [gudangId, setGudangId] = useState<string>(activeWarehouseId ? String(activeWarehouseId) : '');
    const [maxOrders, setMaxOrders] = useState(2000);
    const [mockCount, setMockCount] = useState(200);
    const [batchSize, setBatchSize] = useState(50);
    const [chunkSize, setChunkSize] = useState(50);

    // ------------------------------------------------------------------
    // Cari dari daftar No. Pesanan / No. Resi (lookup)
    // ------------------------------------------------------------------
    const [lookupText, setLookupText] = useState('');
    const [lookupStatus, setLookupStatus] = useState('READY_TO_SHIP');
    const [lookupMax, setLookupMax] = useState(7000);
    const [lookupAuto, setLookupAuto] = useState(true);
    const [lookupUseIndex, setLookupUseIndex] = useState(true);
    /** Batas waktu pencarian live (detik). 0 = tanpa batas. */
    const [lookupBudget, setLookupBudget] = useState(90);
    const [lookupResult, setLookupResult] = useState<LookupOrdersResult | null>(null);
    // Import Excel: satu sheet "Batch N (...)" = satu batch (kolom A mulai A2).
    const [excelBatches, setExcelBatches] = useState<ImportedBatch[] | null>(null);
    const [excelName, setExcelName] = useState('');
    const [excelNote, setExcelNote] = useState('');

    const handleExcelImport = useCallback(async (file: File | null) => {
        if (!file) return;
        setExcelNote('');
        try {
            const data = await file.arrayBuffer();
            const wb = XLSX.read(data);
            const found: ImportedBatch[] = [];
            const skipped: string[] = [];
            wb.SheetNames.forEach((sheetName) => {
                const match = BATCH_SHEET_RE.exec(sheetName);
                if (!match) {
                    skipped.push(sheetName);
                    return;
                }
                const ws = wb.Sheets[sheetName];
                const keywords = ws ? readSheetNumbers(ws) : [];
                if (!keywords.length) {
                    skipped.push(sheetName);
                    return;
                }
                found.push({ name: sheetName.trim(), number: Number(match[1]), keywords });
            });
            if (!found.length) {
                setExcelBatches(null);
                setExcelName('');
                setExcelNote(
                    'Tidak ada sheet bernama "Batch <angka>" yang berisi nomor di kolom A ' +
                    `(sheet terbaca: ${wb.SheetNames.join(', ') || '-'}).`,
                );
                return;
            }
            found.sort((a, b) => (a.number ?? 0) - (b.number ?? 0) || a.name.localeCompare(b.name));
            const total = found.reduce((n, b) => n + b.keywords.length, 0);
            setExcelBatches(found);
            setExcelName(file.name);
            setLookupText(found.flatMap((b) => b.keywords).join('\n'));
            setExcelNote(
                `${found.length} sheet batch terbaca dari ${file.name} — ${total} nomor ` +
                `(${found.map((b) => `${b.name}: ${b.keywords.length}`).join(' • ')}). ` +
                'Batch ini juga dipakai untuk mengelompokkan file PDF (Resi per File Batch diabaikan).' +
                (skipped.length ? ` Sheet dilewati: ${skipped.join(', ')}.` : ''),
            );
            notify(`${total} nomor dari ${found.length} batch Excel siap dicari.`);
        } catch (err: any) {
            setExcelBatches(null);
            setExcelName('');
            setExcelNote(`Gagal membaca file Excel: ${String(err?.message || err)}`);
        }
    }, [notify]);

    const clearExcelImport = useCallback(() => {
        setExcelBatches(null);
        setExcelName('');
        setExcelNote('');
    }, []);

    // ------------------------------------------------------------------
    // Index pesanan aktif (backend: GET /index/status, POST /index/refresh)
    // ------------------------------------------------------------------
    const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
    const [indexBusy, setIndexBusy] = useState(false);
    const [indexNote, setIndexNote] = useState('');

    const loadIndexStatus = useCallback(async () => {
        try {
            setIndexStatus(await gineeBetaApi.indexStatus());
        } catch {
            /* backend belum siap / index dimatikan — bar status disembunyikan */
        }
    }, []);

    useEffect(() => {
        void loadIndexStatus();
        const timer = window.setInterval(() => void loadIndexStatus(), 30000);
        return () => window.clearInterval(timer);
    }, [loadIndexStatus]);

    const handleIndexRefresh = useCallback(async () => {
        const before = indexStatus?.last_run ?? null;
        setIndexBusy(true);
        setIndexNote('');
        try {
            await gineeBetaApi.indexRefresh();
            setIndexNote('Menyegarkan index di latar belakang...');
            // Tunggu worker selesai (last_run berubah), maks 90 detik.
            for (let i = 0; i < 45; i += 1) {
                await new Promise((resolve) => window.setTimeout(resolve, 2000));
                const next = await gineeBetaApi.indexStatus();
                setIndexStatus(next);
                if (next.last_run && next.last_run !== before) break;
            }
            setIndexNote('');
        } catch (err: any) {
            setIndexNote(String(err?.message || err));
        } finally {
            setIndexBusy(false);
        }
    }, [indexStatus]);

    // ------------------------------------------------------------------
    // Hasil proses
    // ------------------------------------------------------------------
    const [job, setJob] = useState<Job | null>(null);
    const [running, setRunning] = useState<'' | 'sync' | 'lookup' | 'labels' | 'dash' | 'batches'>('');
    const [errorMsg, setErrorMsg] = useState('');
    const [sessionId, setSessionId] = useState('');
    const [syncResult, setSyncResult] = useState<SyncOrdersResult | null>(null);
    const [orders, setOrders] = useState<GineeOrder[]>([]);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [search, setSearch] = useState('');
    const [mapFilter, setMapFilter] = useState<'all' | 'mapped' | 'unmapped'>('all');
    const [labelNote, setLabelNote] = useState('');
    const [manualBusy, setManualBusy] = useState(false);
    const [manualNote, setManualNote] = useState('');
    const [batchResult, setBatchResult] = useState<ProcessBatchesResult | null>(null);
    const cancelledRef = useRef(false);

    useEffect(() => () => { cancelledRef.current = true; }, []);

    const effectiveMode = mode;
    const activeWarehouse = activeWarehouseId ? String(activeWarehouseId) : '';

    const runJob = useCallback(
        async (
            kind: 'sync' | 'lookup' | 'labels' | 'dash' | 'batches',
            start: () => Promise<{ job_id: string }>,
        ): Promise<Job | null> => {
            setRunning(kind);
            setErrorMsg('');
            setJob({
                id: 'starting', kind, session_id: null, status: 'queued',
                progress: 0, stage: 'Mengirim permintaan...', logs: [], result: null, error: null,
            });
            try {
                const { job_id } = await start();
                const finished = await waitForJob(job_id, {
                    onUpdate: (j) => setJob(j),
                    isCancelled: () => cancelledRef.current,
                });
                if (finished.status === 'error') {
                    setErrorMsg(finished.error || 'Proses gagal.');
                }
                return finished;
            } catch (err: any) {
                setErrorMsg(String(err?.message || err));
                return null;
            } finally {
                setRunning('');
            }
        },
        [],
    );

    // ------------------------------------------------------------------
    // Aksi
    // ------------------------------------------------------------------
    const handleSync = useCallback(async () => {
        setBatchResult(null);
        setLabelNote('');
        setManualNote('');
        const finished = await runJob('sync', () =>
            gineeBetaApi.syncOrders({
                mode: effectiveMode,
                status: orderStatus,
                date_from: dateFrom || undefined,
                date_to: dateTo || undefined,
                gudang_id: (gudangId || activeWarehouse || '').trim() || undefined,
                max_orders: Number(maxOrders) || 2000,
                mock_count: effectiveMode === 'mock' ? Number(mockCount) || 200 : undefined,
            }),
        );
        const result = finished?.result as SyncOrdersResult | undefined;
        if (!finished || finished.status !== 'done' || !result) {
            setSyncResult(null);
            setOrders([]);
            setSessionId('');
            setSelected(new Set());
            return;
        }
        setSyncResult(result);
        setSessionId(result.session_id);
        setOrders(result.orders || []);
        setSelected(new Set((result.orders || []).map((o) => o.orderId)));
        setBatchResult(null);
        notify(`${fmt(result.total)} pesanan ditarik dari Ginee.`);
    }, [runJob, effectiveMode, orderStatus, dateFrom, dateTo, gudangId, activeWarehouse, maxOrders, mockCount, notify]);

    const handleLookup = useCallback(async () => {
        const text = lookupText.trim();
        const batches = excelBatches && excelBatches.length ? excelBatches : null;
        if (!text && !batches) {
            notify('Tempel dulu daftar No. Pesanan / No. Resi atau import file Excel batch.');
            return;
        }
        const budget = Number.isFinite(Number(lookupBudget))
            ? Math.max(0, Math.round(Number(lookupBudget)))
            : 90;
        setBatchResult(null);
        setLabelNote('');
        setManualNote('');
        setLookupResult(null);
        const finished = await runJob('lookup', () =>
            gineeBetaApi.lookupOrders({
                raw_text: text || undefined,
                batches: batches
                    ? batches.map((b) => ({ name: b.name, number: b.number, keywords: b.keywords }))
                    : undefined,
                mode: effectiveMode,
                status: lookupStatus,
                date_from: dateFrom || undefined,
                date_to: dateTo || undefined,
                gudang_id: (gudangId || activeWarehouse || '').trim() || undefined,
                max_orders: Number(lookupMax) || 7000,
                use_index: lookupUseIndex,
                time_budget_seconds: budget,
                auto_labels: lookupAuto,
                batch_size: Number(batchSize) || 50,
                chunk_size: Number(chunkSize) || 50,
            }),
        );
        const result = finished?.result as LookupOrdersResult | undefined;
        if (!finished || finished.status !== 'done' || !result) {
            setLookupResult(null);
            return;
        }
        setLookupResult(result);
        setSyncResult(result);
        setSessionId(result.session_id);
        setOrders(result.orders || []);
        setSelected(new Set((result.orders || []).map((o) => o.orderId)));
        setSearch('');
        setMapFilter('all');
        if (result.batch_result) setBatchResult(result.batch_result);
        const found = result.keywords_found ?? result.results.length;
        const unverified = result.unverified?.length ?? 0;
        notify(
            `${fmt(found)} dari ${fmt(result.keywords_total)} nomor ketemu.` +
            (unverified
                ? ` ${fmt(unverified)} nomor belum terverifikasi (batas waktu cari habis).`
                : ''),
        );
    }, [
        lookupText, lookupStatus, lookupMax, lookupUseIndex, lookupBudget, lookupAuto, excelBatches,
        effectiveMode, dateFrom, dateTo, gudangId, activeWarehouse, batchSize, chunkSize, runJob, notify,
    ]);

    const handleDiagnose = useCallback(async () => {
        setDiagnosing(true);
        setDiagnoseNote('');
        try {
            const res = await gineeBetaApi.diagnose({
                date_from: dateFrom || undefined,
                date_to: dateTo || undefined,
                status: orderStatus,
                probe: true,
            });
            const rows = (res.results || [])
                .map((r) => `${r.auth_mode}: ${r.ok ? 'OK' : `GAGAL (${r.http_status ?? '-'}) ${r.sample}`}`)
                .join(' | ');
            setDiagnoseNote(`${rows}${res.hint ? ` -> ${res.hint}` : ''}`);
            await refreshStatus();
        } catch (err: any) {
            setDiagnoseNote(String(err?.message || err));
        } finally {
            setDiagnosing(false);
        }
    }, [dateFrom, dateTo, orderStatus, refreshStatus]);

    const selectedIds = useMemo(() => Array.from(selected), [selected]);

    const handleFetchLabels = useCallback(async () => {
        if (!sessionId || selectedIds.length === 0) return;
        setBatchResult(null);
        const finished = await runJob('labels', () =>
            gineeBetaApi.fetchLabels({
                session_id: sessionId,
                order_ids: selectedIds,
                mode: effectiveMode,
                chunk_size: Number(chunkSize) || 50,
            }),
        );
        const result = finished?.result;
        if (finished?.status === 'done' && result) {
            const failedCount = result.failed_count || 0;
            const dashOrders = result.dashboard_orders || 0;
            setLabelNote(
                `${fmt(result.chunks)} chunk label siap untuk ${fmt(result.orders_covered)} pesanan ` +
                `(${fmt(result.total_pdf_urls)} URL PDF).` +
                (dashOrders
                    ? ` ${fmt(dashOrders)} order Shopee dicetak otomatis lewat sesi dashboard Ginee.`
                    : '') +
                (failedCount ? ` ${fmt(failedCount)} pesanan ditolak Ginee saat cetak label.` : '') +
                (result.hint ? ` ${result.hint}` : ''),
            );
            if (failedCount) {
                notify(`${fmt(failedCount)} pesanan ditolak Ginee saat cetak label — lihat catatan di bawah.`);
            } else {
                notify('Label AWB berhasil disiapkan.');
            }
        }
    }, [sessionId, selectedIds, effectiveMode, chunkSize, runJob, notify]);

    /**
     * Cetak label lewat SESI DASHBOARD Ginee (erp.ginee.com) — jalur order
     * Shopee yang ditolak Open API ("Printing does not support custom
     * templates"). Backend memanggil endpoint internal dashboard memakai token
     * GINEE_DASHBOARD_TOKEN (bisa ribuan order per job), lalu PDF gabungannya
     * ikut diproses seperti label biasa: klik "Proses & Buat Batch" setelahnya.
     */
    const handleDashboardLabels = useCallback(async () => {
        if (!sessionId || selectedIds.length === 0) return;
        setBatchResult(null);
        setLabelNote('');
        const finished = await runJob('dash', () =>
            gineeBetaApi.dashboardLabels({
                session_id: sessionId,
                order_ids: selectedIds,
                mode: effectiveMode,
            }),
        );
        const result = finished?.result as DashboardLabelsResult | undefined;
        if (finished?.status === 'done' && result) {
            const failedCount = result.failed_count || 0;
            setLabelNote(
                `Label dicetak lewat dashboard Ginee: ${fmt(result.orders_covered)} pesanan dalam ` +
                `${fmt(result.chunks)} PDF (${fmt(result.total_pdf_urls)} URL).` +
                (failedCount ? ` ${fmt(failedCount)} pesanan gagal dicetak.` : '') +
                ' Lanjut klik "Proses & Buat Batch".',
            );
            notify(`Label ${fmt(result.orders_covered)} pesanan siap dari dashboard Ginee.`);
        }
    }, [sessionId, selectedIds, effectiveMode, runJob, notify]);

    /**
     * Jalur cadangan saat Ginee menolak cetak label lewat API (mis. semua order
     * Shopee): operator cetak label dari dashboard Ginee -> simpan PDF -> upload
     * di sini. Halaman dicocokkan ke pesanan sesi (No. Resi / No. Pesanan) oleh
     * backend, lalu ikut digabung saat "Proses & Buat Batch".
     */
    const handleManualUpload = useCallback(async (file: File | null) => {
        if (!file || !sessionId) return;
        setManualBusy(true);
        setManualNote('');
        try {
            const res: ManualLabelsResult = await gineeBetaApi.uploadManualLabels({
                session_id: sessionId,
                file,
                order_ids: selectedIds.length ? selectedIds : undefined,
                mode: effectiveMode,
            });
            setManualNote(
                `${fmt(res.matched_orders)} pesanan dapat halaman label dari ${res.filename}` +
                ` (${fmt(res.pages_matched)} halaman)` +
                (res.unmatched_pages ? `, ${fmt(res.unmatched_pages)} halaman tidak cocok.` : '.') +
                ' Lanjut klik "Proses & Buat Batch".',
            );
            notify(`${fmt(res.matched_orders)} pesanan dapat label dari upload manual.`);
        } catch (err: any) {
            setManualNote(`Gagal upload label manual: ${String(err?.message || err)}`);
        } finally {
            setManualBusy(false);
        }
    }, [sessionId, selectedIds, effectiveMode, notify]);

    const handleProcessBatches = useCallback(async () => {
        if (!sessionId || selectedIds.length === 0) return;
        const finished = await runJob('batches', () =>
            gineeBetaApi.processBatches({
                session_id: sessionId,
                order_ids: selectedIds,
                batch_size: Number(batchSize) || 50,
                mode: effectiveMode,
            }),
        );
        const result = finished?.result as ProcessBatchesResult | undefined;
        if (finished?.status === 'done' && result) {
            setBatchResult(result);
            notify(`${fmt(result.total_batches)} file batch siap diunduh.`);
        }
    }, [sessionId, selectedIds, batchSize, effectiveMode, runJob, notify]);

    // ------------------------------------------------------------------
    // Seleksi & filter tabel
    // ------------------------------------------------------------------
    const toggleOne = useCallback((orderId: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(orderId)) next.delete(orderId);
            else next.add(orderId);
            return next;
        });
    }, []);

    const filteredOrders = useMemo(() => {
        const q = search.trim().toLowerCase();
        return orders.filter((o) => {
            if (mapFilter === 'mapped' && !o.mapped) return false;
            if (mapFilter === 'unmapped' && o.mapped) return false;
            if (!q) return true;
            return (
                o.orderSn.toLowerCase().includes(q) ||
                o.trackingNumber.toLowerCase().includes(q) ||
                o.skus.toLowerCase().includes(q) ||
                o.rak.toLowerCase().includes(q) ||
                o.internal_id.toLowerCase().includes(q) ||
                o.courier.toLowerCase().includes(q)
            );
        });
    }, [orders, search, mapFilter]);

    const renderedOrders = useMemo(
        () => filteredOrders.slice(0, MAX_ROWS_RENDERED),
        [filteredOrders],
    );

    const selectFiltered = useCallback(() => {
        setSelected((prev) => {
            const next = new Set(prev);
            filteredOrders.forEach((o) => next.add(o.orderId));
            return next;
        });
    }, [filteredOrders]);

    const clearFiltered = useCallback(() => {
        setSelected((prev) => {
            const next = new Set(prev);
            filteredOrders.forEach((o) => next.delete(o.orderId));
            return next;
        });
    }, [filteredOrders]);

    const allFilteredSelected =
        filteredOrders.length > 0 && filteredOrders.every((o) => selected.has(o.orderId));

    const busy = running !== '';
    const logs = job?.logs || [];
    const progress = job?.progress ?? 0;
    // Batch dari import Excel: file PDF mengikuti kelompok sheet Excel, bukan
    // potong "Resi per File Batch".
    const excelBatchMode =
        (lookupResult?.batch_summary?.length ?? 0) > 0 || (excelBatches?.length ?? 0) > 0;

    return (
        <div className="space-y-5 animate-in fade-in duration-300">
            {/* Header */}
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div className="flex items-start gap-3">
                    <div className="w-12 h-12 rounded-xl bg-indigo-100 border border-indigo-200 flex items-center justify-center flex-shrink-0">
                        <FiCloud className="w-6 h-6 text-indigo-600" />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Ginee API Sync</h1>
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-200">
                                BETA
                            </span>
                        </div>
                        <p className="text-sm text-gray-500">
                            Tarik pesanan Ginee Open API, petakan SKU ke ID Internal &amp; Nomor Rak,
                            lalu pecah label AWB per N resi.
                        </p>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => void refreshStatus()}
                        className="px-3 py-2 rounded-lg border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                    >
                        <FiRefreshCw className="w-4 h-4" /> Cek Koneksi
                    </button>
                    <button
                        type="button"
                        onClick={() => void handleDiagnose()}
                        disabled={diagnosing || !status?.configured}
                        title={
                            status?.configured
                                ? 'Uji mode signature Ginee satu per satu'
                                : 'Isi GINEE_ACCESS_KEY & GINEE_SECRET_KEY di .env dulu'
                        }
                        className="px-3 py-2 rounded-lg border border-indigo-200 bg-indigo-50 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 flex items-center gap-2"
                    >
                        <FiWifi className="w-4 h-4" /> {diagnosing ? 'Menguji...' : 'Diagnosa API'}
                    </button>
                </div>
            </div>

            {/* Status koneksi */}
            <div className="rounded-xl border border-gray-200 bg-white p-4">
                {statusError ? (
                    <div className="flex items-start gap-2 text-sm text-rose-700">
                        <FiXCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                        <span>{statusError}</span>
                    </div>
                ) : !status ? (
                    <div className="text-sm text-gray-500">Memuat status koneksi...</div>
                ) : (
                    <div className="grid gap-3 md:grid-cols-4">
                        <InfoChip
                            label="Kredensial Ginee"
                            value={status.configured ? 'Terpasang' : 'Belum diisi (.env)'}
                            tone={status.configured ? 'ok' : 'warn'}
                        />
                        <InfoChip label="Access Key" value={status.access_key || '-'} />
                        <InfoChip label="Mode Signature" value={status.auth_mode} />
                        <InfoChip label="Base URL" value={status.base_url} />
                    </div>
                )}
                {diagnoseNote && (
                    <div className="mt-3 text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3 break-words">
                        {diagnoseNote}
                    </div>
                )}
            </div>

            {/* Filter & pengaturan */}
            <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-gray-800">Sumber Data</span>
                    <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setMode('live')}
                            className={`px-3 py-1.5 text-sm font-medium ${
                                mode === 'live' ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
                            }`}
                        >
                            Ginee Live
                        </button>
                        <button
                            type="button"
                            onClick={() => setMode('mock')}
                            className={`px-3 py-1.5 text-sm font-medium border-l border-gray-200 ${
                                mode === 'mock' ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
                            }`}
                        >
                            Simulasi (Mock)
                        </button>
                    </div>
                    {mode === 'mock' && (
                        <span className="text-xs text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-full px-2 py-0.5">
                            Tanpa kredensial Ginee — data dummy, pipeline tetap sama
                        </span>
                    )}
                </div>

                <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-4">
                    <Field label="Status Pesanan">
                        <select
                            value={orderStatus}
                            onChange={(e) => setOrderStatus(e.target.value)}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm bg-white"
                        >
                            <option value="READY_TO_SHIP">READY_TO_SHIP</option>
                            <option value="PROCESSED">PROCESSED</option>
                            <option value="SHIPPED">SHIPPED</option>
                            <option value="ALL">Semua Status</option>
                        </select>
                    </Field>
                    <Field label="Tanggal Dari">
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => setDateFrom(e.target.value)}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                    <Field label="Tanggal Sampai">
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => setDateTo(e.target.value)}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                    <Field label="ID Gudang (opsional)">
                        <input
                            type="text"
                            value={gudangId}
                            onChange={(e) => setGudangId(e.target.value)}
                            placeholder="kosong = semua gudang"
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                    <Field label="Maks. Pesanan (live)">
                        <input
                            type="number"
                            min={1}
                            value={maxOrders}
                            onChange={(e) => setMaxOrders(Number(e.target.value))}
                            disabled={mode !== 'live'}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400"
                        />
                    </Field>
                    <Field label="Jumlah Pesanan (mock)">
                        <input
                            type="number"
                            min={1}
                            max={5000}
                            value={mockCount}
                            onChange={(e) => setMockCount(Number(e.target.value))}
                            disabled={mode !== 'mock'}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-400"
                        />
                    </Field>
                    <Field label="Resi per File Batch">
                        <input
                            type="number"
                            min={1}
                            max={500}
                            value={batchSize}
                            onChange={(e) => setBatchSize(Number(e.target.value))}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                    <Field label="Order per Chunk Label">
                        <input
                            type="number"
                            min={1}
                            max={100}
                            value={chunkSize}
                            onChange={(e) => setChunkSize(Number(e.target.value))}
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={() => void handleSync()}
                        disabled={busy || (mode === 'live' && !status?.configured)}
                        title={
                            mode === 'live' && !status?.configured
                                ? 'Kredensial Ginee belum diisi di .env'
                                : 'Tarik pesanan dari Ginee'
                        }
                        className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-2"
                    >
                        <FiPlay className="w-4 h-4" />
                        {running === 'sync' ? 'Menarik pesanan...' : 'Sinkronkan Pesanan'}
                    </button>
                    {syncResult && (
                        <span className="text-xs text-gray-600">
                            Sesi <span className="font-mono">{syncResult.session_id}</span> •{' '}
                            {fmt(syncResult.total)} pesanan • {fmt(syncResult.mapped)} cocok mapping •{' '}
                            {fmt(syncResult.with_rak)} punya Nomor Rak • {fmt(syncResult.sku_map_size)} SKU di master
                        </span>
                    )}
                </div>
                {mode === 'live' && status && !status.configured && (
                    <div className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                        <FiAlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                        <span>
                            Kredensial Ginee belum diset. Tambahkan{' '}
                            <code className="font-mono">GINEE_ACCESS_KEY</code> dan{' '}
                            <code className="font-mono">GINEE_SECRET_KEY</code> di file{' '}
                            <code className="font-mono">.env</code> pada root project, lalu restart backend.
                            Sementara itu, gunakan mode Simulasi (Mock).
                        </span>
                    </div>
                )}
            </div>
            {/* Cari dari daftar No. Pesanan / No. Resi */}
            <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-3">
                <div className="flex items-start gap-2">
                    <FiSearch className="w-4 h-4 text-indigo-600 mt-0.5 flex-shrink-0" />
                    <div>
                        <h2 className="text-sm font-bold text-gray-900">
                            Cari &amp; Ambil Label dari Daftar No. Pesanan / No. Resi
                        </h2>
                        <p className="text-xs text-gray-500 leading-relaxed">
                            Tempel <b>No. Pesanan marketplace</b> (mis.{' '}
                            <span className="font-mono">26122703C71R2Q</span>) atau{' '}
                            <b>No. Resi / AWB</b> (mis.{' '}
                            <span className="font-mono">SPXID06557357147C</span>) — satu per baris, boleh
                            dipisah koma/spasi, satuan atau massal (mis. 50 nomor sekaligus). Pencarian
                            menyisir pesanan pada rentang <b>Tanggal Dari/Sampai</b> di atas, lalu
                            menampilkan status Ginee (READY_TO_SHIP / PAID / SHIPPING / …) dan status
                            cetak label (sudah / belum dicetak). Order ID Ginee (SO...) juga bisa
                            dicari. Bila dengan status terpilih masih ada nomor yang belum ketemu,
                            penyisiran <b>otomatis diulang dengan Semua Status</b> (mis. pesanan yang
                            masih <b>PAID</b> tidak masuk filter READY_TO_SHIP). Pesanan yang belum
                            diproses (PAID / belum ada No. Resi) tetap ditampilkan, tetapi labelnya
                            baru bisa dicetak setelah diproses di Ginee.
                        </p>
                    </div>
                </div>
                {/* Index pesanan aktif (dibangun worker latar) — dipakai lookup cepat */}
                {indexStatus && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                        <FiCloud className="w-3.5 h-3.5 text-indigo-600 flex-shrink-0" />
                        {!indexStatus.enabled ? (
                            <span>
                                Index pesanan aktif dimatikan (<code className="font-mono">GINEE_INDEX_ENABLED=0</code>) —
                                pencarian menyisir Ginee langsung.
                            </span>
                        ) : (
                            <>
                                <span>
                                    <b className="text-gray-900">Index pesanan aktif:</b>{' '}
                                    {fmt(indexStatus.active)} pesanan
                                    {Object.keys(indexStatus.by_status || {}).length > 0 && (
                                        <>
                                            {' ('}
                                            {Object.entries(indexStatus.by_status)
                                                .map(([st, n]) => `${st.replace(/_/g, ' ')} ${fmt(n)}`)
                                                .join(' · ')}
                                            {')'}
                                        </>
                                    )}
                                    {indexStatus.missing > 0 && (
                                        <> • {fmt(indexStatus.missing)} sudah tidak aktif (pindah status / lewat jendela)</>
                                    )}
                                    {indexStatus.last_run_ago != null && (
                                        <> • diperbarui {fmtAgo(indexStatus.last_run_ago)}</>
                                    )}
                                    {!indexStatus.worker_running && <> • worker belum berjalan</>}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => void handleIndexRefresh()}
                                    disabled={indexBusy || (mode === 'live' && !status?.configured)}
                                    title="Sisir ulang pesanan aktif di Ginee sekarang (berjalan di latar belakang)"
                                    className="px-2.5 py-1 rounded-lg border border-gray-300 bg-white text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 flex items-center gap-1.5"
                                >
                                    <FiRefreshCw className={`w-3.5 h-3.5 ${indexBusy ? 'animate-spin' : ''}`} />
                                    {indexBusy ? 'Menyegarkan...' : 'Perbarui sekarang'}
                                </button>
                            </>
                        )}
                        {indexNote && <span className="text-gray-500">{indexNote}</span>}
                        {indexStatus.error && (
                            <span className="text-amber-700 flex items-center gap-1" title={indexStatus.error}>
                                <FiAlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                                {indexStatus.error.slice(0, 90)}
                            </span>
                        )}
                    </div>
                )}
                {/* Import Excel: 1 sheet "Batch N (...)" = 1 batch, nomor di kolom A mulai A2 */}
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <label
                            className={`px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-800 text-sm font-semibold hover:bg-emerald-100 flex items-center gap-2 cursor-pointer ${
                                busy ? 'opacity-50 cursor-not-allowed' : ''
                            }`}
                            title={
                                excelName
                                    ? `File terpasang: ${excelName} — klik untuk mengganti`
                                    : 'Pilih file Excel berisi sheet "Batch 1 (50 Resi - 72 SKU)", "Batch 2 (...)", dst. Nomor diambil dari kolom A mulai baris 2.'
                            }
                        >
                            <FiFileText className="w-4 h-4" />
                            {excelName ? `Ganti File Excel (${excelName})` : 'Import Excel Batch'}
                            <input
                                type="file"
                                accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                                className="hidden"
                                disabled={busy}
                                onChange={(e) => {
                                    const f = e.target.files?.[0] || null;
                                    e.target.value = '';
                                    void handleExcelImport(f);
                                }}
                            />
                        </label>
                        {excelBatches && (
                            <>
                                <button
                                    type="button"
                                    onClick={clearExcelImport}
                                    disabled={busy}
                                    className="px-3 py-2 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 flex items-center gap-1.5"
                                >
                                    <FiTrash2 className="w-3.5 h-3.5" /> Hapus Import
                                </button>
                                <span className="text-[11px] text-gray-600">
                                    Batch Excel aktif — file PDF akan dibuat per batch ini (aturan
                                    &quot;Resi per File Batch&quot; diabaikan).
                                </span>
                            </>
                        )}
                    </div>
                    <div className="text-[11px] text-gray-500 leading-relaxed">
                        Ambil nomor dari sheet yang namanya mengandung <b>Batch 1, Batch 2, dst</b>{' '}
                        (mis. <span className="font-mono">Batch 1 (50 Resi - 72 SKU)</span>) — bagian dalam
                        kurung boleh berubah-ubah. Yang dibaca hanya <b>kolom A mulai baris 2</b> (A1 =
                        judul kolom). Jumlah resi per batch bebas, tidak harus 50.
                    </div>
                    {excelNote && (
                        <div className="text-[11px] text-gray-700 bg-white border border-gray-200 rounded-lg p-2.5 break-words">
                            {excelNote}
                        </div>
                    )}
                    {excelBatches && excelBatches.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {excelBatches.map((b) => (
                                <span
                                    key={b.name}
                                    className="text-[11px] font-semibold px-2 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200"
                                >
                                    {b.name} • {fmt(b.keywords.length)} nomor
                                </span>
                            ))}
                        </div>
                    )}
                </div>
                <textarea
                    value={lookupText}
                    onChange={(e) => setLookupText(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    placeholder={'26122703C71R2Q\n261223N34435QP\nSPXID06557357147C\n3405959957010432145'}
                    className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-mono"
                />
                <div className="flex flex-wrap items-end gap-3">
                    <Field label="Status disisir">
                        <select
                            value={lookupStatus}
                            onChange={(e) => setLookupStatus(e.target.value)}
                            title="Status Ginee yang disisir. Bila masih ada nomor yang belum ketemu, otomatis disisir ulang dengan Semua Status."
                            className="rounded-lg border border-gray-200 px-3 py-2 text-sm bg-white"
                        >
                            <option value="READY_TO_SHIP">READY_TO_SHIP (Siap Dikirim)</option>
                            <option value="PAID">PAID (Sudah Dibayar, belum diproses)</option>
                            <option value="SHIPPING">SHIPPING (Dalam Pengiriman)</option>
                            <option value="PENDING_PAYMENT">PENDING_PAYMENT (Belum Bayar)</option>
                            <option value="CANCELLED">CANCELLED (Dibatalkan)</option>
                            <option value="ALL">Semua Status</option>
                        </select>
                    </Field>
                    <Field label="Maks. pesanan disisir">
                        <input
                            type="number"
                            min={1}
                            value={lookupMax}
                            onChange={(e) => setLookupMax(Number(e.target.value))}
                            title="Batas jumlah pesanan yang disisir (satu hari sibuk bisa lebih dari 6.000 pesanan untuk semua status)"
                            className="w-32 rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                    <Field label="Batas waktu cari (dtk)">
                        <input
                            type="number"
                            min={0}
                            value={lookupBudget}
                            onChange={(e) => setLookupBudget(Number(e.target.value))}
                            title="Batas waktu penyisiran live. Nomor yang belum tersisir sampai batas waktu dilaporkan 'belum terverifikasi' (bukan 'tidak ditemukan'). 0 = tanpa batas waktu."
                            className="w-32 rounded-lg border border-gray-200 px-3 py-2 text-sm"
                        />
                    </Field>
                    <label
                        className="flex items-center gap-2 text-sm text-gray-700 pb-2"
                        title="Cari kandidat di index lokal dulu (instan), lalu diverifikasi live ke Ginee. Bila dimatikan, Ginee disisir langsung."
                    >
                        <input
                            type="checkbox"
                            checked={lookupUseIndex}
                            onChange={(e) => setLookupUseIndex(e.target.checked)}
                            className="w-4 h-4 accent-indigo-600"
                        />
                        Cari dari index dulu (cepat)
                    </label>
                    <label className="flex items-center gap-2 text-sm text-gray-700 pb-2">
                        <input
                            type="checkbox"
                            checked={lookupAuto}
                            onChange={(e) => setLookupAuto(e.target.checked)}
                            className="w-4 h-4 accent-indigo-600"
                        />
                        Langsung ambil label PDF setelah ketemu
                    </label>
                    <button
                        type="button"
                        onClick={() => void handleLookup()}
                        disabled={busy || (mode === 'live' && !status?.configured)}
                        title={
                            mode === 'live' && !status?.configured
                                ? 'Kredensial Ginee belum diisi di .env'
                                : 'Cari nomor di Ginee lalu ambil label PDF-nya'
                        }
                        className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-2"
                    >
                        <FiSearch className="w-4 h-4" />
                        {running === 'lookup' ? 'Mencari & mengambil label...' : 'Cari & Ambil Label'}
                    </button>
                </div>
                {lookupResult && (
                    <div className="space-y-2">
                        <div className="text-xs text-gray-600">
                            <b className="text-gray-900">
                                {fmt(lookupResult.keywords_found ?? lookupResult.results.length)}
                            </b>{' '}
                            dari {fmt(lookupResult.keywords_total)} nomor ketemu •{' '}
                            {fmt(lookupResult.matched_count)} pesanan unik • disisir{' '}
                            {fmt(lookupResult.scanned_orders)} pesanan (status{' '}
                            {lookupResult.status_used}
                            {lookupResult.status_fallback ? ', otomatis disisir ulang' : ''}) •{' '}
                            {lookupResult.lookup_source === 'index' && (
                                <span className="text-emerald-700 font-semibold">
                                    dari index ({fmt(lookupResult.index_hits)} nomor
                                    {lookupResult.index_age_seconds != null
                                        ? `, umur index ${fmtAgo(lookupResult.index_age_seconds)}`
                                        : ''}
                                    , diverifikasi live)
                                </span>
                            )}
                            {lookupResult.lookup_source === 'index+live' && (
                                <span className="text-emerald-700 font-semibold">
                                    {fmt(lookupResult.index_hits)} nomor dari index
                                </span>
                            )}
                            {(lookupResult.lookup_source === 'live' || !lookupResult.lookup_source) && (
                                <span>sisir langsung Ginee</span>
                            )}{' '}
                            • sesi <span className="font-mono">{lookupResult.session_id}</span>
                        </div>
                        {lookupResult.batch_summary && lookupResult.batch_summary.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {lookupResult.batch_summary.map((b) => {
                                    const ok = b.found >= b.total;
                                    return (
                                        <span
                                            key={b.name}
                                            title={
                                                b.not_found.length
                                                    ? `Belum ketemu: ${b.not_found.slice(0, 15).join(', ')}${b.not_found.length > 15 ? ' ...' : ''}`
                                                    : 'Semua nomor batch ini ketemu'
                                            }
                                            className={`text-[11px] font-semibold px-2 py-1 rounded-full border ${
                                                ok
                                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                    : 'bg-amber-50 text-amber-800 border-amber-200'
                                            }`}
                                        >
                                            {b.name} • {fmt(b.found)}/{fmt(b.total)} ketemu
                                        </span>
                                    );
                                })}
                            </div>
                        )}
                        {(lookupResult.unverified?.length ?? 0) > 0 && (
                            <div className="text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg p-2.5 break-words space-y-1">
                                <div>
                                    <b>
                                        {fmt(lookupResult.unverified!.length)} nomor belum terverifikasi
                                    </b>{' '}
                                    — pencarian dihentikan
                                    {lookupResult.budget_seconds
                                        ? ` setelah ${fmt(lookupResult.budget_seconds)} dtk`
                                        : ''}{' '}
                                    (batas waktu / batas pesanan) sebelum semua pesanan selesai
                                    disisir, jadi nomor ini <b>belum tentu tidak ada</b> di Ginee.
                                </div>
                                <div className="font-mono">
                                    {lookupResult.unverified!.slice(0, 20).join(', ')}
                                    {lookupResult.unverified!.length > 20 ? ' ...' : ''}
                                </div>
                                <div>
                                    Persempit <b>Tanggal Dari/Sampai</b>, naikkan{' '}
                                    <b>Batas waktu cari</b>, atau cari ulang nomor tersebut saja.
                                </div>
                            </div>
                        )}
                        {lookupResult.not_found.length > 0 && (
                            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 break-words">
                                <b>{fmt(lookupResult.not_found.length)} nomor tidak ditemukan:</b>{' '}
                                <span className="font-mono">
                                    {lookupResult.not_found.slice(0, 20).join(', ')}
                                    {lookupResult.not_found.length > 20 ? ' ...' : ''}
                                </span>
                                .{' '}
                                {lookupResult.status_fallback
                                    ? 'Sudah otomatis disisir ulang dengan Semua Status. '
                                    : ''}
                                Pastikan rentang Tanggal Dari/Sampai mencakup tanggal pesanan dibuat,
                                atau naikkan Maks. pesanan disisir.
                            </div>
                        )}
                        {lookupResult.label_error && (
                            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 break-words">
                                {lookupResult.label_error}
                            </div>
                        )}
                        {lookupResult.results.length > 0 && (
                            <LookupTable results={lookupResult.results} />
                        )}
                    </div>
                )}
            </div>
            {/* Progres & log */}
            {job && (
                <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-sm font-semibold text-gray-800 flex items-center gap-2">
                            {job.status === 'error' ? (
                                <FiXCircle className="w-4 h-4 text-rose-500" />
                            ) : job.status === 'done' ? (
                                <FiCheckCircle className="w-4 h-4 text-emerald-500" />
                            ) : (
                                <FiRefreshCw className="w-4 h-4 text-indigo-500 animate-spin" />
                            )}
                            {job.stage || (job.status === 'done' ? 'Selesai' : 'Memproses...')}
                        </span>
                        <span className="text-xs text-gray-500 font-mono">{Math.round(progress)}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
                        <div
                            className={`h-full rounded-full transition-all duration-300 ${
                                job.status === 'error' ? 'bg-rose-500' : job.status === 'done' ? 'bg-emerald-500' : 'bg-indigo-600'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
                        />
                    </div>
                    {errorMsg && (
                        <div className="flex items-start gap-2 text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">
                            <FiAlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                            <span className="break-words">{errorMsg}</span>
                        </div>
                    )}
                    {logs.length > 0 && (
                        <div className="max-h-56 overflow-y-auto rounded-lg bg-slate-900 p-3 font-mono text-[11px] leading-relaxed space-y-0.5">
                            {logs.slice(-200).map((line, idx) => (
                                <div key={`${line.t}-${idx}`} className={levelClass(line.level)}>
                                    <span className="text-slate-500">{line.t}</span> {line.msg}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {/* Daftar pesanan */}
            {orders.length > 0 && (
                <div className="rounded-xl border border-gray-200 bg-white">
                    <div className="p-4 border-b border-gray-100 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                        <div>
                            <h2 className="text-base font-bold text-gray-900">
                                Pesanan Ginee{' '}
                                <span className="text-gray-400 font-normal">({fmt(filteredOrders.length)} tampil)</span>
                            </h2>
                            <p className="text-xs text-gray-500">
                                Centang pesanan yang ingin dibuatkan label &amp; batch. Terpilih:{' '}
                                <span className="font-semibold text-indigo-700">{fmt(selected.size)}</span> resi
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="relative">
                                <FiSearch className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    placeholder="Cari resi / order / SKU / rak"
                                    className="pl-9 pr-3 py-2 rounded-lg border border-gray-200 text-sm w-64"
                                />
                            </div>
                            <select
                                value={mapFilter}
                                onChange={(e) => setMapFilter(e.target.value as 'all' | 'mapped' | 'unmapped')}
                                className="rounded-lg border border-gray-200 px-3 py-2 text-sm bg-white"
                            >
                                <option value="all">Semua</option>
                                <option value="mapped">Sudah cocok mapping</option>
                                <option value="unmapped">Belum cocok mapping</option>
                            </select>
                            <button
                                type="button"
                                onClick={allFilteredSelected ? clearFiltered : selectFiltered}
                                className="px-3 py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                                {allFilteredSelected ? 'Kosongkan pilihan' : 'Pilih semua yang tampil'}
                            </button>
                        </div>
                    </div>
                    <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                        <table className="w-full text-sm">
                            <thead className="bg-gray-50 sticky top-0 z-10">
                                <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                                    <th className="p-3 w-10"></th>
                                    <th className="p-3">Order SN</th>
                                    <th className="p-3">Resi</th>
                                    <th className="p-3">Kurir</th>
                                    <th className="p-3">SKU</th>
                                    <th className="p-3 text-right">Qty</th>
                                    <th className="p-3">ID Internal</th>
                                    <th className="p-3">Nomor Rak</th>
                                    <th className="p-3">Mapping</th>
                                </tr>
                            </thead>
                            <tbody>
                                {renderedOrders.map((o) => {
                                    const checked = selected.has(o.orderId);
                                    return (
                                        <tr
                                            key={o.orderId}
                                            onClick={() => toggleOne(o.orderId)}
                                            className={`border-t border-gray-100 cursor-pointer hover:bg-indigo-50/40 ${
                                                checked ? 'bg-indigo-50/30' : ''
                                            }`}
                                        >
                                            <td className="p-3">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={() => toggleOne(o.orderId)}
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="w-4 h-4 accent-indigo-600"
                                                />
                                            </td>
                                            <td className="p-3 font-mono text-xs text-gray-800">{o.orderSn || '-'}</td>
                                            <td className="p-3 font-mono text-xs text-gray-800">{o.trackingNumber || '-'}</td>
                                            <td className="p-3 text-xs text-gray-700">{o.courier || '-'}</td>
                                            <td className="p-3 text-xs text-gray-700 max-w-[220px] truncate" title={o.skus}>
                                                {o.skus || '-'}
                                            </td>
                                            <td className="p-3 text-right text-xs text-gray-700">{fmt(o.qty_total)}</td>
                                            <td className="p-3 text-xs text-gray-800">{o.internal_id || '-'}</td>
                                            <td className="p-3 text-xs font-semibold text-gray-900">{o.rak || '-'}</td>
                                            <td className="p-3">
                                                {o.mapped ? (
                                                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                                                        Cocok
                                                    </span>
                                                ) : (
                                                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                                                        Belum
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {filteredOrders.length > MAX_ROWS_RENDERED && (
                        <div className="px-4 py-3 text-xs text-gray-500 border-t border-gray-100">
                            Menampilkan {fmt(MAX_ROWS_RENDERED)} dari {fmt(filteredOrders.length)} baris. Gunakan
                            pencarian/filter untuk mempersempit tampilan. Kotak centang "Pilih semua yang tampil"
                            berlaku untuk seluruh baris yang cocok dengan filter.
                        </div>
                    )}
                    {/* Aksi label & batch */}
                    <div className="p-4 border-t border-gray-100 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => void handleFetchLabels()}
                                disabled={busy || !sessionId || selected.size === 0}
                                title={
                                    status?.dashboard?.configured
                                        ? 'Order Shopee otomatis dicetak lewat sesi dashboard Ginee; channel lain lewat Open API.'
                                        : 'Cetak label lewat Open API Ginee (order Shopee akan ditolak sampai GINEE_DASHBOARD_TOKEN diset).'
                                }
                                className="px-4 py-2 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold hover:bg-indigo-100 disabled:opacity-50 flex items-center gap-2"
                            >
                                <FiPrinter className="w-4 h-4" />
                                {running === 'labels'
                                    ? 'Mengambil label AWB...'
                                    : `Ambil Label AWB (${fmt(selected.size)} resi)`}
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleDashboardLabels()}
                                disabled={busy || !sessionId || selected.size === 0}
                                title={
                                    status?.dashboard?.configured
                                        ? 'Cetak label massal lewat sesi login dashboard Ginee (jalur Shopee).'
                                        : 'Token dashboard Ginee belum diset: isi GINEE_DASHBOARD_TOKEN di .env.ginee lalu restart backend.'
                                }
                                className="px-4 py-2 rounded-lg border border-sky-200 bg-sky-50 text-sky-700 text-sm font-semibold hover:bg-sky-100 disabled:opacity-50 flex items-center gap-2"
                            >
                                <FiPrinter className="w-4 h-4" />
                                {running === 'dash'
                                    ? 'Mencetak label Shopee...'
                                    : `Cetak Label Shopee (Dashboard) (${fmt(selected.size)} resi)`}
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleProcessBatches()}
                                disabled={busy || !sessionId || selected.size === 0}
                                title={
                                    excelBatchMode
                                        ? 'File PDF dibuat per batch sesuai sheet Excel yang diimpor (Resi per File Batch diabaikan)'
                                        : 'Urutkan per Zona/Nomor Rak lalu potong N resi per file PDF'
                                }
                                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2"
                            >
                                <FiDownload className="w-4 h-4" />
                                {running === 'batches'
                                    ? 'Memecah batch...'
                                    : excelBatchMode
                                        ? `Proses & Buat Batch (batch Excel: ${fmt(lookupResult?.batch_summary?.length ?? excelBatches?.length ?? 0)} file)`
                                        : `Proses & Buat Batch (${fmt(batchSize)} resi/file)`}
                            </button>
                            {mode === 'mock' && (
                                <span className="text-xs text-gray-500">
                                    Mode simulasi: "Ambil Label AWB" opsional — batch bisa langsung dibuat.
                                </span>
                            )}
                            <label
                                className={`px-4 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-sm font-semibold hover:bg-amber-100 flex items-center gap-2 ${
                                    busy || !sessionId || manualBusy
                                        ? 'opacity-50 cursor-not-allowed'
                                        : 'cursor-pointer'
                                }`}
                            >
                                <FiUpload className="w-4 h-4" />
                                {manualBusy ? 'Mengunggah...' : 'Upload PDF Label Manual'}
                                <input
                                    type="file"
                                    accept="application/pdf,.pdf"
                                    className="hidden"
                                    disabled={busy || !sessionId || manualBusy}
                                    onChange={(e) => {
                                        const f = e.target.files?.[0] || null;
                                        e.target.value = '';
                                        void handleManualUpload(f);
                                    }}
                                />
                            </label>
                        </div>
                        <div className="text-[11px] text-gray-500">
                            Order Shopee dicetak otomatis lewat sesi dashboard Ginee saat "Ambil Label AWB" / "Cari &amp;
                            Ambil Label" (bila <code>GINEE_DASHBOARD_TOKEN</code> sudah diset); channel lain tetap lewat
                            Open API. <strong>Upload PDF Label Manual</strong> = cadangan: pakai bila token belum
                            diset/kadaluarsa atau label dicetak dari luar &mdash; halaman dicocokkan otomatis lewat No.
                            Resi / No. Pesanan.
                        </div>
                        {status?.dashboard && !status.dashboard.configured && (
                            <div className="text-[11px] text-sky-800 bg-sky-50 border border-sky-200 rounded-lg p-2.5 break-words">
                                Tombol &quot;Cetak Label Shopee (Dashboard)&quot; belum aktif: token sesi dashboard Ginee
                                belum diset. Login ke erp.ginee.com &rarr; F12 &rarr; tab Network &rarr; klik request
                                <code> order-print </code> &rarr; klik kanan &rarr; Copy as cURL &rarr; ambil bagian
                                &quot;authorization: Bearer ...&quot; &rarr; simpan sebagai <code>GINEE_DASHBOARD_TOKEN</code>{' '}
                                di <code>.env.ginee</code> &rarr; restart backend.
                            </div>
                        )}
                        {manualNote && (
                            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 break-words">
                                {manualNote}
                            </div>
                        )}
                        {labelNote && (
                            <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
                                {labelNote}
                            </div>
                        )}
                    </div>
                </div>
            )}
            {/* Hasil batch */}
            {batchResult && (
                <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                        <div>
                            <h2 className="text-base font-bold text-gray-900">Hasil Batch Label</h2>
                            <p className="text-xs text-gray-500">
                                {fmt(batchResult.total_batches)} file • {fmt(batchResult.total_orders_in_batches)} resi •{' '}
                                {fmt(batchResult.total_pages)} halaman •{' '}
                                {batchResult.batch_mode === 'excel'
                                    ? 'mengikuti batch Excel (tanpa potong N resi)'
                                    : `${fmt(batchResult.batch_size)} resi per file`}
                            </p>
                        </div>
                        {batchResult.batches.length > 0 && (
                            <a
                                href={absBetaUrl(batchResult.zip_url)}
                                download={batchResult.zip_name || 'Semua_Batch_Resi.zip'}
                                className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 flex items-center gap-2 w-fit"
                            >
                                <FiDownload className="w-4 h-4" /> Download ALL (ZIP)
                            </a>
                        )}
                    </div>

                    {batchResult.warnings.length > 0 && (
                        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1">
                            {batchResult.warnings.slice(0, 10).map((w, i) => (
                                <div key={i} className="flex items-start gap-2">
                                    <FiAlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                                    <span className="break-words">{w}</span>
                                </div>
                            ))}
                        </div>
                    )}

                    {batchResult.missing_label_count > 0 && (
                        <div className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg p-3">
                            <div className="font-semibold mb-1">
                                {fmt(batchResult.missing_label_count)} pesanan tidak mendapat halaman label:
                            </div>
                            <ul className="list-disc pl-5 space-y-0.5 max-h-32 overflow-y-auto">
                                {batchResult.missing_label_orders.slice(0, 50).map((m, i) => (
                                    <li key={i}>
                                        <span className="font-mono">
                                            {m.orderSn || '-'} / {m.trackingNumber || '-'}
                                            {m.skus ? ` • ${m.skus}` : ''}
                                        </span>
                                        {m.reason && (
                                            <span className="block pl-0.5 text-rose-700">
                                                ↳ {m.reason}
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                            {batchResult.missing_label_hint && (
                                <div className="mt-2 rounded border border-rose-300 bg-white/70 px-2 py-1.5 text-rose-900">
                                    {batchResult.missing_label_hint}
                                </div>
                            )}
                            {batchResult.unmatched_pages > 0 && (
                                <div className="mt-1">
                                    {fmt(batchResult.unmatched_pages)} halaman PDF tidak bisa dicocokkan ke pesanan.
                                </div>
                            )}
                        </div>
                    )}

                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                        {batchResult.batches.map((b) => (
                            <BatchCard key={b.index} batch={b} />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

// ----------------------------------------------------------------------
// Komponen kecil khusus file ini
// ----------------------------------------------------------------------
const InfoChip: React.FC<{ label: string; value: string; tone?: 'ok' | 'warn' }> = ({
    label,
    value,
    tone,
}) => (
    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
        <div className="text-[11px] uppercase tracking-wide text-gray-500">{label}</div>
        <div
            className={`text-sm font-semibold break-all ${
                tone === 'ok' ? 'text-emerald-700' : tone === 'warn' ? 'text-amber-700' : 'text-gray-900'
            }`}
        >
            {value}
        </div>
    </div>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <label className="block">
        <span className="block text-xs font-medium text-gray-600 mb-1">{label}</span>
        {children}
    </label>
);

const BatchCard: React.FC<{ batch: BatchFile }> = ({ batch }) => (
    <div className="rounded-lg border border-gray-200 p-3 space-y-2 bg-white">
        <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
                <div className="text-sm font-bold text-gray-900">
                    {batch.name || `Batch ${batch.index}`}
                </div>
                <div className="text-[11px] text-gray-500 font-mono break-all">{batch.filename}</div>
            </div>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 flex-shrink-0">
                {fmt(batch.count)} resi • {fmt(batch.pages)} hal
            </span>
        </div>
        <div className="text-xs text-gray-600 grid grid-cols-2 gap-x-2 gap-y-1">
            <span>
                Urutan resi: {fmt(batch.start_no)}–{fmt(batch.end_no)}
            </span>
            <span
                className="truncate"
                title={`${batch.rak_from || '-'} → ${batch.rak_to || '-'}`}
            >
                Rak: {batch.rak_from || '-'} → {batch.rak_to || '-'}
            </span>
        </div>
        <div className="flex items-center gap-2 pt-1">
            <a
                href={`${absBetaUrl(batch.url)}?inline=1`}
                target="_blank"
                rel="noreferrer"
                className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 hover:bg-gray-50 flex items-center gap-1.5"
            >
                <FiEye className="w-3.5 h-3.5" /> Preview
            </a>
            <a
                href={absBetaUrl(batch.url)}
                download={batch.filename}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 flex items-center gap-1.5"
            >
                <FiDownload className="w-3.5 h-3.5" /> Download
            </a>
        </div>
    </div>
);

/** Jenis pencocokan (matched_by dari backend) -> label yang mudah dibaca. */
const MATCH_LABELS: Record<string, string> = {
    orderSn: 'No. Pesanan',
    orderId: 'Order ID Ginee',
    tracking: 'No. Resi',
    package: 'No. Paket',
    mock: 'Simulasi',
};

const LookupTable: React.FC<{ results: LookupRow[] }> = ({ results }) => {
    const showBatch = results.some((r) => !!r.batch);
    return (
    <div className="overflow-x-auto max-h-[380px] overflow-y-auto border border-gray-100 rounded-lg">
        <table className="w-full text-sm">
            <thead className="bg-gray-50 sticky top-0 z-10">
                <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                    <th className="p-2">Nomor Dicari</th>
                    {showBatch && <th className="p-2">Batch</th>}
                    <th className="p-2">Cocok via</th>
                    <th className="p-2">No. Pesanan</th>
                    <th className="p-2">No. Resi</th>
                    <th className="p-2">Kurir</th>
                    <th className="p-2">Status Ginee</th>
                    <th className="p-2">Label</th>
                    <th className="p-2">Rak</th>
                </tr>
            </thead>
            <tbody>
                {results.map((r, idx) => {
                    const printed = (r.labelPrintStatus || '').toUpperCase() === 'PRINTED';
                    return (
                        <tr key={`${r.keyword}-${idx}`} className="border-t border-gray-100">
                            <td className="p-2 font-mono text-xs text-gray-800">{r.keyword}</td>
                            {showBatch && (
                                <td className="p-2 text-xs text-gray-700">{r.batch || '-'}</td>
                            )}
                            <td className="p-2 text-xs text-gray-600">
                                {MATCH_LABELS[r.matched_by] || r.matched_by || '-'}
                            </td>
                            <td className="p-2 font-mono text-xs text-gray-800">{r.orderSn || '-'}</td>
                            <td className="p-2 font-mono text-xs text-gray-800">
                                {r.trackingNumber || (
                                    <span
                                        className="font-sans text-gray-400"
                                        title="Belum ada No. Resi — pesanan belum diproses di Ginee"
                                    >
                                        belum ada
                                    </span>
                                )}
                            </td>
                            <td className="p-2 text-xs text-gray-700">{r.courier || '-'}</td>
                            <td className="p-2 text-xs text-gray-700">{r.status || '-'}</td>
                            <td className="p-2">
                                {r.labelPrintStatus ? (
                                    <span
                                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${
                                            printed
                                                ? 'bg-emerald-100 text-emerald-700'
                                                : 'bg-amber-100 text-amber-700'
                                        }`}
                                        title={r.labelPrintTime || ''}
                                    >
                                        {printed ? 'Sudah dicetak' : 'Belum dicetak'}
                                    </span>
                                ) : (
                                    <span className="text-xs text-gray-400">-</span>
                                )}
                            </td>
                            <td className="p-2 text-xs font-semibold text-gray-900">{r.rak || '-'}</td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    </div>
    );
};

export default GineeApiSyncBeta;
