import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    Copy,
    ArrowLeft,
    Download,
    FileSpreadsheet,
    FileText,
    ClipboardList,
    Trash2,
    Search,
    Calendar,
    ChevronLeft,
    ChevronRight,
    X,
    RefreshCw,
    AlertTriangle,
    Check,
    CheckCircle2,
    Database,
    ChevronDown,
    Unlock,
} from 'lucide-react';
import axios from 'axios';
import { API_CONFIG } from '../constants';
import { deleteHistoryFromLocal, deleteProcessedItemsByExcelFile } from '../utils/db';
import { supabase } from '../supabaseClient';
import {
    getR2DownloadLinks,
    prefetchR2BatchLinks,
    deleteR2Batch,
    R2BatchLinksMap,
    R2DownloadType,
} from '../utils/r2Storage';

const RETENTION_DAYS = 90;

function getJakartaDateStr(dateInput: string | number | Date): string {
    return new Date(dateInput).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

function getRetentionCutoffDate(): Date {
    const d = new Date();
    d.setDate(d.getDate() - RETENTION_DAYS);
    return d;
}

function getRetentionMinDateStr(): string {
    const d = getRetentionCutoffDate();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function readDbMode(): 'cloud' | 'local' {
    try {
        const stored = localStorage.getItem('dbMode') || localStorage.getItem('db_mode');
        return stored === 'local' ? 'local' : 'cloud';
    } catch {
        return 'cloud';
    }
}

interface HistoryRecord {
    id: string;
    created_at: string;
    excel_filename: string;
    pdf_filenames: string[];
    total_excel_awb: number;
    matched_count: number;
    unmatched_excel_count: number;
    unmatched_pdf_count: number;
    matched_awbs?: any[];
    unmatched_excel_awbs?: any[];
    unmatched_pdf_awbs?: any[];
    username?: string;
    r2_files?: {
        manifest_key?: string;
        gudang_id?: string;
        batch_date?: string;
    } | null;
}

const HISTORY_SUMMARY_COLS =
    'id, created_at, excel_filename, pdf_filenames, total_excel_awb, matched_count, unmatched_excel_count, unmatched_pdf_count, username, r2_files';
const HISTORY_CACHE_PREFIX = 'order_history_cache_v3_r2files_90d_';

function readHistoryCache(key: string) {
    try {
        const raw = sessionStorage.getItem(key);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

// OJOL tidak punya AWB/Resi. Pakai ID Pesanan dari baris yang sama sebagai pengganti.
function resolveAwbResi(awb: unknown, idPesanan: unknown, pdfName: unknown): string {
    const awbText = awb === null || awb === undefined ? '' : String(awb).trim();
    if (awbText && awbText !== '-') return awbText;
    const isOjol = String(pdfName ?? '').toUpperCase().includes('OJOL');
    if (!isOjol) return awbText;
    const fallback = idPesanan === null || idPesanan === undefined ? '' : String(idPesanan).trim();
    return fallback === '-' ? '' : fallback;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

interface OrderHistoryProps {
    user: { username: string; role: string; tenant_id?: string; parent_account?: string; assigned_warehouses?: string[] } | null;
    activeWarehouseId?: string | null;
}

const OrderHistory: React.FC<OrderHistoryProps> = ({ user, activeWarehouseId }) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [searchCategory, setSearchCategory] = useState<'all' | 'excel' | 'pdf' | 'awb'>('all');
    const [exactMatch, setExactMatch] = useState(false);
    const [hasUnmatched, setHasUnmatched] = useState(false); // Filter: Ada Unmatched (excel/pdf only > 0)
    const [selectedDate, setSelectedDate] = useState<string>(() => {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }); // Default to Today
    const [currentPage, setCurrentPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(10); // 10 / 20 / 50 / 100

    const initTenantId = user?.tenant_id || user?.username || 'unknown';
    const initCacheKey = `${HISTORY_CACHE_PREFIX}${initTenantId}_${selectedDate}_${currentPage}_${rowsPerPage}_0`;
    const initialCache = readHistoryCache(initCacheKey);

    const [history, setHistory] = useState<HistoryRecord[]>(initialCache?.data || []);
    const [loading, setLoading] = useState(!initialCache);
    const [detailLoading, setDetailLoading] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [selectedRecord, setSelectedRecord] = useState<HistoryRecord | null>(null);
    const [activeTab, setActiveTab] = useState<'matched' | 'unmatched_excel' | 'unmatched_pdf'>('matched');
    const [showMatchedModal, setShowMatchedModal] = useState(false);
    const [isCopiedModalData, setIsCopiedModalData] = useState(false);
    const [isCopiedPdfModalData, setIsCopiedPdfModalData] = useState(false);
    const [quickCardToast, setQuickCardToast] = useState<string | null>(null);

    const [totalRecords, setTotalRecords] = useState<number>(initialCache?.count || 0);
    const [refreshTrigger, setRefreshTrigger] = useState(0); // increment to force refetch
    const [isMultiSearch, setIsMultiSearch] = useState(false);
    const [downloadingTypes, setDownloadingTypes] = useState<Partial<Record<R2DownloadType, boolean>>>({});
    const prefetchedR2CacheRef = useRef<{
        historyId: string;
        checked: boolean;
        links: R2BatchLinksMap | null;
    }>({ historyId: '', checked: false, links: null });

    useEffect(() => {
        if (!selectedRecord?.id) {
            prefetchedR2CacheRef.current = { historyId: '', checked: false, links: null };
            return;
        }
        const dbMode = readDbMode();
        if (dbMode !== 'cloud') return;

        let cancelled = false;
        const targetId = selectedRecord.id;
        prefetchedR2CacheRef.current = { historyId: targetId, checked: false, links: null };

        prefetchR2BatchLinks({
            historyId: targetId,
            gudangId: selectedRecord.r2_files?.gudang_id || activeWarehouseId,
            batchDate: selectedRecord.r2_files?.batch_date || selectedRecord.created_at,
            excelFilename: selectedRecord.excel_filename,
            pdfFilenames: selectedRecord.pdf_filenames,
            user,
        }).then((res) => {
            if (cancelled) return;
            prefetchedR2CacheRef.current = {
                historyId: targetId,
                checked: true,
                links: res?.ok ? res.links : null,
            };
        });

        return () => {
            cancelled = true;
        };
    }, [selectedRecord?.id, activeWarehouseId, user]);

    const loadRecordDetails = async (record: HistoryRecord, openModal = false) => {
        setSelectedRecord(record);
        if (openModal) setShowMatchedModal(true);
        if (record.matched_awbs !== undefined) return;

        setDetailLoading(true);
        try {
            const { data, error } = await supabase
                .from('label_process_history')
                .select('matched_awbs, unmatched_excel_awbs, unmatched_pdf_awbs')
                .eq('id', record.id)
                .single();
            if (!error && data) {
                const enriched: HistoryRecord = {
                    ...record,
                    matched_awbs: data.matched_awbs || [],
                    unmatched_excel_awbs: data.unmatched_excel_awbs || [],
                    unmatched_pdf_awbs: data.unmatched_pdf_awbs || [],
                };
                setSelectedRecord(prev => (prev && prev.id === record.id ? enriched : prev));
                setHistory(prev => prev.map(item => (item.id === record.id ? enriched : item)));
            }
        } catch (err) {
            console.warn('[OrderHistory] Gagal memuat rincian AWB:', err);
        } finally {
            setDetailLoading(false);
        }
    };

    // Debounce searchQuery
    const [debouncedQuery, setDebouncedQuery] = useState(searchQuery);
    useEffect(() => {
        const handler = setTimeout(() => {
            setDebouncedQuery(searchQuery);
        }, 500); // 500ms debounce
        return () => clearTimeout(handler);
    }, [searchQuery]);

    // Admin same-day cancel confirmation state (scoped to today only, requires Admin password)
    const [showAdminCancelConfirm, setShowAdminCancelConfirm] = useState(false);
    const [adminCancelPassword, setAdminCancelPassword] = useState('');
    const [adminCancelError, setAdminCancelError] = useState('');
    const [adminCancelVerifying, setAdminCancelVerifying] = useState(false);

    useEffect(() => {
        setShowAdminCancelConfirm(false);
        setAdminCancelPassword('');
        setAdminCancelError('');
    }, [selectedRecord?.id]);

    // DevMode for permanent delete (Standardized global check)
    const [headerClickCount, setHeaderClickCount] = useState(0);
    const [devMode, setDevMode] = useState(() => localStorage.getItem('global_devmode') === 'true');
    const clickTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const devBufferRef = useRef('');

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            devBufferRef.current = (devBufferRef.current + e.key).slice(-20);
            if (devBufferRef.current.toLowerCase().endsWith('devmode')) {
                setDevMode(prev => {
                    const newState = !prev;
                    localStorage.setItem('global_devmode', newState.toString());
                    alert(newState ? '🔓 DevMode Aktif! Tombol hapus permanen sekarang tersedia.' : '🔒 DevMode Nonaktif.');
                    return newState;
                });
                devBufferRef.current = '';
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, []);

    const handleHeaderClick = () => {
        // Clear any existing timeout
        if (clickTimeoutRef.current) {
            clearTimeout(clickTimeoutRef.current);
        }

        const newCount = headerClickCount + 1;
        setHeaderClickCount(newCount);

        console.log(`DevMode Click: ${newCount}/10`);

        if (newCount === 10) {
            setDevMode(true);
            localStorage.setItem('global_devmode', 'true');
            alert('🔓 DevMode Aktif! Tombol hapus permanen sekarang tersedia.');
            console.log('✅ DevMode Activated!');
            // Don't reset counter after activation
            return;
        }

        // Reset counter after 5 seconds of inactivity
        clickTimeoutRef.current = setTimeout(() => {
            setHeaderClickCount(0);
            console.log('⏰ Click counter reset (timeout)');
        }, 5000);
    };

    const handlePermanentDelete = async (record: HistoryRecord) => {
        if (!devMode) return;

        const confirmDelete = window.confirm(
            `⚠️ HAPUS PERMANEN\n\nApakah Anda yakin ingin menghapus record ini?\n\nFile: ${record.excel_filename}\nTanggal: ${new Date(record.created_at).toLocaleString('id-ID')}\n\n⚠️ PERINGATAN:\n- Data history akan dihapus permanen dari Supabase & Local DB\n- Hasil backup (Excel/PDF) akan dihapus dari server\n- Data duplikat (processed_items) akan ikut dihapus\n\nLanjutkan?`
        );

        if (!confirmDelete) return;

        setDeleteLoading(true);
        try {
            const dbMode = readDbMode();

            // 1. Delete archived files from Cloudflare R2
            if (dbMode === 'cloud') {
                await deleteR2Batch({
                    historyId: record.id,
                    gudangId: record.r2_files?.gudang_id || activeWarehouseId,
                    batchDate: record.r2_files?.batch_date || record.created_at,
                    excelFilename: record.excel_filename,
                    pdfFilenames: record.pdf_filenames,
                    user,
                });
            }

            // 2. Delete via Backend API (Full Cleanup: DB + Files + Cascading)
            await axios.delete(`${API_CONFIG.BASE_URL}/history/${record.id}`);

            // 2. Delete from Local DB (Always)
            try {
                await deleteHistoryFromLocal(record.id);
                if (record.excel_filename) {
                    await deleteProcessedItemsByExcelFile(record.excel_filename);
                }
            } catch (localErr) {
                console.warn('[LOCAL] Deletion from IndexedDB failed:', localErr);
            }

            alert('✅ Record + data processed_items + file backup berhasil dihapus permanen.');
            console.log('✅ Deleted record successfully:', record.id);

            setSelectedRecord(null);
            setRefreshTrigger(t => t + 1); // trigger refetch
        } catch (error) {
            console.error('Error deleting record:', error);
            alert('❌ Gagal menghapus record. Silakan coba lagi.');
        } finally {
            setDeleteLoading(false);
        }
    };

    const handleUserDelete = async (record: HistoryRecord, skipConfirm = false) => {
        if (!skipConfirm) {
            const confirmDelete = window.confirm(
                `Hapus riwayat "${record.excel_filename}"?\n\nData dan file terkait akan dihapus permanen. Tindakan ini tidak dapat dibatalkan.`
            );

            if (!confirmDelete) return;
        }

        setDeleteLoading(true);
        try {
            const dbMode = readDbMode();

            // 1. Delete from Cloud (Cloudflare R2 + Supabase) if in cloud mode
            if (dbMode === 'cloud') {
                await deleteR2Batch({
                    historyId: record.id,
                    gudangId: record.r2_files?.gudang_id || activeWarehouseId,
                    batchDate: record.r2_files?.batch_date || record.created_at,
                    excelFilename: record.excel_filename,
                    pdfFilenames: record.pdf_filenames,
                    user,
                });
            }

            // 2. Delete from Supabase (Backend API)
            try {
                await axios.delete(`${API_CONFIG.BASE_URL}/history/${record.id}?username=${encodeURIComponent(user?.username || '')}`);
            } catch (beErr) {
                console.warn('[BACKEND] Backend delete endpoint warning:', beErr);
            }

            // 2.5 Hapus ke akarnya (processed_items) langsung lewat Supabase client
            try {
                const dbMode = readDbMode();
                if (dbMode === 'cloud') {
                    const { supabase } = await import('../supabaseClient');
                    if (record.excel_filename) {
                        const { error: cascadeErr } = await supabase.from('processed_items').delete().eq('excel_filename', record.excel_filename);
                        if (cascadeErr) console.error('[CASCADE] Failed to delete processed_items by excel:', cascadeErr);
                    }
                    if (record.matched_awbs && Array.isArray(record.matched_awbs) && record.matched_awbs.length > 0) {
                        const orderIds: string[] = [];
                        for (const item of record.matched_awbs) {
                            try {
                                if (typeof item === 'string' && item.startsWith('{')) {
                                    const parsed = JSON.parse(item);
                                    if (parsed.id_pesanan) orderIds.push(String(parsed.id_pesanan));
                                    if (parsed.awb) orderIds.push(String(parsed.awb));
                                } else if (typeof item === 'object' && item !== null) {
                                    if ((item as any).id_pesanan) orderIds.push(String((item as any).id_pesanan));
                                    if ((item as any).awb) orderIds.push(String((item as any).awb));
                                } else {
                                    orderIds.push(String(item));
                                }
                            } catch {
                                orderIds.push(String(item));
                            }
                        }
                        const BATCH_SIZE = 50;
                        for (let i = 0; i < orderIds.length; i += BATCH_SIZE) {
                            const chunk = orderIds.slice(i, i + BATCH_SIZE);
                            await supabase.from('processed_items').delete().in('order_id', chunk);
                            await supabase.from('processed_items').delete().in('awb', chunk);
                        }
                    }
                }
            } catch (cascadeOuterErr) {
                console.error('[CASCADE] Error during frontend cascade delete:', cascadeOuterErr);
            }

            // 3. Cleanup local IndexedDB just in case
            try {
                await deleteHistoryFromLocal(record.id);
                if (record.excel_filename) {
                    await deleteProcessedItemsByExcelFile(record.excel_filename);
                }
            } catch (localErr) {
                console.warn('[LOCAL] Deletion from IndexedDB failed:', localErr);
            }

            alert('✅ Riwayat berhasil dihapus secara permanen.');
            setSelectedRecord(null);
            setRefreshTrigger(t => t + 1);
        } catch (error: any) {
            console.error('Error deleting record:', error);
            const msg = error.response?.data?.detail || 'Gagal menghapus record.';
            alert(`❌ ${msg}`);
        } finally {
            setDeleteLoading(false);
        }
    };

    const handleAdminTodayCancelSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedRecord || !user?.username || !adminCancelPassword) return;
        if (getJakartaDateStr(selectedRecord.created_at) !== getJakartaDateStr(Date.now())) {
            setAdminCancelError('Hanya batch tanggal hari ini yang dapat dibatalkan.');
            return;
        }
        setAdminCancelVerifying(true);
        setAdminCancelError('');
        try {
            const { data: userData, error: verifyError } = await supabase
                .from('auth_users')
                .select('id')
                .eq('username', user.username)
                .eq('password', adminCancelPassword)
                .single();

            if (verifyError || !userData) {
                setAdminCancelError('Password salah! Coba lagi.');
                setAdminCancelPassword('');
                return;
            }

            setShowAdminCancelConfirm(false);
            setAdminCancelPassword('');
            await handleUserDelete(selectedRecord, true);
        } catch {
            setAdminCancelError('Gagal verifikasi password. Cek koneksi dan coba lagi.');
        } finally {
            setAdminCancelVerifying(false);
        }
    };

    // ─── Fetch + Effects (all-in-one) ─────────────────────────────────────────
    // Main trigger: re-fetch when page, date, search filters, or refreshTrigger changes
    // 'cancelled' flag prevents React 18 Strict Mode double-mount from leaving loading=true forever
    useEffect(() => {
        let cancelled = false;

        const doFetch = async () => {
            const activeTenantId = user?.tenant_id || user?.username || 'unknown';
            const canUseCache = !debouncedQuery && !isMultiSearch && searchCategory === 'all';
            const cacheKey = canUseCache
                ? `${HISTORY_CACHE_PREFIX}${activeTenantId}_${selectedDate || 'all'}_${currentPage}_${rowsPerPage}_${hasUnmatched ? 1 : 0}`
                : '';
            const cached = cacheKey ? readHistoryCache(cacheKey) : null;

            if (cached) {
                setHistory(cached.data || []);
                setTotalRecords(cached.count || 0);
                setLoading(false);
            } else {
                setLoading(true);
            }
            
            try {
                // ═══ SUPABASE PATH (Primary Source of Truth) ═══
                // Fast RPC search (skip when date/unmatched filter active or multi-search)
                if (debouncedQuery && debouncedQuery.length > 2
                    && !selectedDate
                    && !hasUnmatched
                    && !isMultiSearch
                    && (searchCategory === 'all' || searchCategory === 'pdf' || searchCategory === 'awb')) {
                    try {
                        const { data, error } = await supabase.rpc('search_label_history', { keyword: debouncedQuery });
                        if (!error && data) {
                            const cutoffMs = getRetentionCutoffDate().getTime();
                            const recentRows = (data as HistoryRecord[]).filter(
                                (row) => !row.created_at || new Date(row.created_at).getTime() >= cutoffMs
                            );
                            if (!cancelled) { setHistory(recentRows); setTotalRecords(recentRows.length); }
                            return;
                        }
                        if (error) console.warn('⚠️ RPC failed:', error.message);
                    } catch (err) {
                        console.error('RPC error:', err);
                    }
                }

                // Needs client-side array filter ONLY when doing partial AWB/PDF search without exact match
                const term = debouncedQuery.trim();
                const willUseExactArray = !!(debouncedQuery && !isMultiSearch && searchCategory !== 'excel' && (exactMatch || (term.length >= 7 && !term.includes(' '))));
                const needsClientFilter = !isMultiSearch && !!(debouncedQuery && (searchCategory === 'all' || searchCategory === 'pdf' || searchCategory === 'awb')) && !willUseExactArray;

                // Hanya unduh kolom JSON array besar (matched_awbs, dll.) saat benar-benar filter array di client
                let query = supabase
                    .from('label_process_history')
                    .select((needsClientFilter ? '*' : HISTORY_SUMMARY_COLS) as '*', { count: 'exact' });

                // Multi-Tenant Isolation
                const isDev = user?.role === 'developer' || user?.username === 'developer';
                if (!isDev) {
                    if (activeTenantId === 'kalindojkt' || user?.parent_account === 'kalindojkt' || user?.username === 'kalindojkt') {
                        query = query.in('tenant_id', ['kalindojkt', 'ainul@labelflow.com']);
                    } else if (activeTenantId === 'kalindosby' || user?.parent_account === 'kalindosby' || user?.username === 'kalindosby') {
                        query = query.eq('tenant_id', 'kalindosby');
                    } else if (activeTenantId && activeTenantId !== 'unknown') {
                        query = query.eq('tenant_id', activeTenantId);
                    }
                }

                // Enforce 90-day (3-month) retention boundary
                const retentionCutoffIso = getRetentionCutoffDate().toISOString();
                query = query.gte('created_at', retentionCutoffIso);

                // Date filter — WIB (UTC+7)
                if (selectedDate) {
                    const [yyyy, mm, dd] = selectedDate.split('-').map(Number);
                    const startUTC = new Date(Date.UTC(yyyy, mm - 1, dd, 0, 0, 0, 0));
                    startUTC.setUTCHours(startUTC.getUTCHours() - 7);
                    const endUTC = new Date(Date.UTC(yyyy, mm - 1, dd, 23, 59, 59, 999));
                    endUTC.setUTCHours(endUTC.getUTCHours() - 7);
                    query = query
                        .gte('created_at', startUTC.toISOString())
                        .lte('created_at', endUTC.toISOString());
                }

                // Optimasi Search logic (Single or Multi)
                let useExactArraySearch = false;

                if (debouncedQuery) {
                    if (isMultiSearch) {
                        const queries = debouncedQuery.split(/[\n,]+/).map(q => q.trim()).filter(q => q.length > 0);
                        if (queries.length > 0) {
                            if (searchCategory === 'awb' || searchCategory === 'all') {
                                query = query.or(`matched_awbs.ov.{${queries.join(',')}},unmatched_excel_awbs.ov.{${queries.join(',')}},unmatched_pdf_awbs.ov.{${queries.join(',')}}`);
                            } else if (searchCategory === 'pdf') {
                                query = query.overlaps('pdf_filenames', queries);
                            } else if (searchCategory === 'excel') {
                                query = query.filter('excel_filename', 'in', `(${queries.map(q => `"${q}"`).join(',')})`);
                            }
                        }
                    } else {
                        // Single Search
                        if (searchCategory === 'excel') {
                            query = query.ilike('excel_filename', exactMatch ? term : `%${term}%`);
                        } else {
                            useExactArraySearch = willUseExactArray;
                            
                            if (useExactArraySearch) {
                                if (searchCategory === 'pdf') {
                                    query = query.contains('pdf_filenames', [term]);
                                } else if (searchCategory === 'awb') {
                                    query = query.or(`matched_awbs.cs.{${term}},unmatched_excel_awbs.cs.{${term}},unmatched_pdf_awbs.cs.{${term}}`);
                                } else if (searchCategory === 'all') {
                                    query = query.or(`excel_filename.ilike.%${term}%,matched_awbs.cs.{${term}},unmatched_excel_awbs.cs.{${term}},unmatched_pdf_awbs.cs.{${term}}`);
                                }
                            }
                        }
                    }
                }

                // Unmatched filter
                if (hasUnmatched) {
                    query = query.or('unmatched_excel_count.gt.0,unmatched_pdf_count.gt.0');
                }

                query = query.order('created_at', { ascending: false });

                if (!needsClientFilter) {
                    const from = (currentPage - 1) * rowsPerPage;
                    query = query.range(from, from + rowsPerPage - 1);
                } else {
                    query = query.limit(500);
                }

                const { data, count, error } = await query;
                if (error) throw error;

                if (cancelled) return;

                let filteredData = data || [];
                let filteredCount = count ?? 0;

                if (needsClientFilter) {
                    const searchLower = debouncedQuery!.toLowerCase();
                    filteredData = filteredData.filter((record: any) => {
                        const matchText = (text: string) =>
                            exactMatch ? text.toLowerCase() === searchLower : text.toLowerCase().includes(searchLower);
                        if ((searchCategory === 'all' || searchCategory === 'pdf') && record.pdf_filenames?.some((p: string) => matchText(p))) return true;
                        if ((searchCategory === 'all' || searchCategory === 'awb') && record.matched_awbs?.some((a: any) => {
                            const aStr = typeof a === 'object' && a !== null ? `${a.id_pesanan || ''} ${a.awb || ''}` : String(a);
                            return matchText(aStr);
                        })) return true;
                        if (searchCategory === 'all' && record.excel_filename && matchText(record.excel_filename)) return true;
                        return false;
                    });
                    filteredCount = filteredData.length;
                    const from = (currentPage - 1) * rowsPerPage;
                    filteredData = filteredData.slice(from, from + rowsPerPage);
                }

                setHistory(filteredData);
                setTotalRecords(filteredCount);

                if (cacheKey) {
                    try {
                        sessionStorage.setItem(cacheKey, JSON.stringify({ data: filteredData, count: filteredCount }));
                    } catch {
                        // Abaikan bila penuh
                    }
                }
                return;
            } catch (err: any) {
                console.warn('[OrderHistory] Supabase fetch failed, trying local DB fallback:', err);
                try {
                    const { getHistoryFromLocal } = await import('../utils/db');
                    const localData = await getHistoryFromLocal();
                    if (!cancelled && localData && localData.length > 0) {
                        setHistory(localData.slice(0, rowsPerPage));
                        setTotalRecords(localData.length);
                        return;
                    }
                } catch (localErr) {
                    console.error('Local fallback error:', localErr);
                }

                if (!cancelled) {
                    setHistory([]);
                    setTotalRecords(0);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        doFetch();
        return () => { cancelled = true; };
    }, [currentPage, selectedDate, debouncedQuery, searchCategory, exactMatch, hasUnmatched, refreshTrigger, rowsPerPage, isMultiSearch, user?.tenant_id, user?.username, user?.role]);

    const formatDate = (dateStr: string) => {
        return new Date(dateStr).toLocaleString('id-ID', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    };

    const [deleteLoading, setDeleteLoading] = useState(false);

    const handleDelete = async (record: HistoryRecord) => {
        if (!confirm(`Yakin ingin MENGHAPUS PERMANEN riwayat "${record.excel_filename}"?\n\nData di database (history & items) serta file backup di server akan dihapus.\nTindakan ini tidak bisa dibatalkan.`)) {
            return;
        }

        setDeleteLoading(true);
        try {
            // 1. Direct Supabase cascade delete on client
            const dbMode = readDbMode();
            if (dbMode === 'cloud') {
                try {
                    const { supabase } = await import('../supabaseClient');
                    if (record.excel_filename) {
                        await supabase.from('processed_items').delete().eq('excel_filename', record.excel_filename);
                    }
                    if (record.matched_awbs && Array.isArray(record.matched_awbs) && record.matched_awbs.length > 0) {
                        const orderIds: string[] = [];
                        for (const item of record.matched_awbs) {
                            try {
                                if (typeof item === 'string' && item.startsWith('{')) {
                                    const parsed = JSON.parse(item);
                                    if (parsed.id_pesanan) orderIds.push(String(parsed.id_pesanan));
                                    if (parsed.awb) orderIds.push(String(parsed.awb));
                                } else if (typeof item === 'object' && item !== null) {
                                    if ((item as any).id_pesanan) orderIds.push(String((item as any).id_pesanan));
                                    if ((item as any).awb) orderIds.push(String((item as any).awb));
                                } else {
                                    orderIds.push(String(item));
                                }
                            } catch {
                                orderIds.push(String(item));
                            }
                        }
                        const BATCH_SIZE = 50;
                        for (let i = 0; i < orderIds.length; i += BATCH_SIZE) {
                            const chunk = orderIds.slice(i, i + BATCH_SIZE);
                            await supabase.from('processed_items').delete().in('order_id', chunk);
                            await supabase.from('processed_items').delete().in('awb', chunk);
                        }
                    }
                    await supabase.from('label_process_history').delete().eq('id', record.id);
                } catch (sbErr) {
                    console.warn('[SUPABASE] Direct client deletion warning:', sbErr);
                }
            }

            // 2. Call backend for files cleanup
            try {
                await fetch(`${API_CONFIG.BASE_URL}/history/${record.id}`, {
                    method: 'DELETE',
                });
            } catch (beErr) {
                console.warn('[BACKEND] Backend delete endpoint warning:', beErr);
            }

            // 3. Cleanup local IndexedDB
            try {
                await deleteHistoryFromLocal(record.id);
                if (record.excel_filename) {
                    await deleteProcessedItemsByExcelFile(record.excel_filename);
                }
            } catch (localErr) {
                console.warn('[LOCAL] Deletion from IndexedDB failed:', localErr);
            }

            alert('✅ Riwayat dan data pesanan terkait berhasil dihapus permanen.');
            setSelectedRecord(null);
            setRefreshTrigger(t => t + 1); // trigger refetch
        } catch (error) {
            console.error('Delete error:', error);
            alert('Gagal menghapus data.');
        } finally {
            setDeleteLoading(false);
        }
    };

    const triggerDirectDownload = (url: string, filename?: string) => {
        const a = document.createElement('a');
        a.href = url;
        if (filename) a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    };

    const handleDownload = async (type: R2DownloadType, record: HistoryRecord) => {
        if (downloadingTypes[type]) return;
        setDownloadingTypes((prev) => ({ ...prev, [type]: true }));

        try {
            const dbMode = readDbMode();
            const isAttachmentOnly = type === 'excel' || type === 'packing-list';

            // 1. CLOUDFLARE R2 SIGNED DOWNLOAD (pakai cache prefetch jika sudah siap → instan)
            if (dbMode === 'cloud') {
                const cache = prefetchedR2CacheRef.current;
                let links =
                    cache.historyId === record.id && cache.links
                        ? cache.links[type] || []
                        : null;

                // Hanya hit /download-link kalau prefetch belum selesai/tidak ada manifest
                if (links === null && !(cache.historyId === record.id && cache.checked && !cache.links)) {
                    links = await getR2DownloadLinks({
                        historyId: record.id,
                        gudangId: record.r2_files?.gudang_id || activeWarehouseId,
                        batchDate: record.r2_files?.batch_date || record.created_at,
                        type,
                        excelFilename: record.excel_filename,
                        pdfFilenames: record.pdf_filenames,
                        user,
                    });
                }

                if (links && links.length > 0) {
                    if (isAttachmentOnly) {
                        links.forEach((item) => triggerDirectDownload(item.url, item.filename));
                    } else {
                        links.forEach((item) => window.open(item.url, '_blank'));
                    }
                    return;
                }
            }

            // 2. FALLBACK TO LOCAL BACKEND
            let url = `${API_CONFIG.BASE_URL}/download-backup?type=${type}&date=${record.created_at}&excel=${encodeURIComponent(record.excel_filename)}`;

            if (type === 'packing-list') {
                const pdfName = record.pdf_filenames && record.pdf_filenames.length > 0
                    ? record.pdf_filenames[0].replace(/\.pdf$/i, '')
                    : record.excel_filename.replace(/\.xlsx?$/i, '');
                const params = new URLSearchParams({
                    date: record.created_at,
                    excel: record.excel_filename,
                    pdf_name: pdfName,
                });
                const effectiveGid = activeWarehouseId || (typeof window !== 'undefined' ? localStorage.getItem('active_gudang_id') : null);
                if (effectiveGid) params.set('gudang_id', effectiveGid);
                if (record.username || user?.username) params.set('username', record.username || user?.username || '');
                if ((record as any).tenant_id || user?.tenant_id) params.set('tenant_id', (record as any).tenant_id || user?.tenant_id || '');
                url = `${API_CONFIG.BASE_URL}/generate-packing-list?${params.toString()}`;
            }

            if (isAttachmentOnly) {
                triggerDirectDownload(url);
            } else {
                window.open(url, '_blank');
            }
        } catch (error) {
            console.error('Download error:', error);
            alert('Gagal mendownload file. Kemungkinan file arsip belum terunggah atau sudah melewati masa simpan 90 hari.');
        } finally {
            setTimeout(() => {
                setDownloadingTypes((prev) => ({ ...prev, [type]: false }));
            }, 1200);
        }
    };

    const [copyMessage, setCopyMessage] = useState<string | null>(null);

    const copyToClipboard = (awbs: any[], label: string) => {
        if (!awbs || awbs.length === 0) {
            setCopyMessage('Tidak ada data');
            setTimeout(() => setCopyMessage(null), 2000);
            return;
        }
        
        const pdfHint = (selectedRecord?.pdf_filenames && selectedRecord.pdf_filenames.length > 0) ? selectedRecord.pdf_filenames.join(', ') : '-';
        const text = awbs.map(item => {
            if (typeof item === 'object' && item !== null) {
                const resolvedAwb = resolveAwbResi(item.awb, item.id_pesanan, pdfHint);
                return item.id_pesanan ? `${resolvedAwb}	${item.id_pesanan}` : resolvedAwb;
            }
            return `'${item}`;
        }).join('\n');
        
        navigator.clipboard.writeText(text).then(() => {
            setCopyMessage(`✓ ${awbs.length} ${label} disalin`);
            setTimeout(() => setCopyMessage(null), 2000);
        });
    };

    if (selectedRecord) {
        return (
            <div className="space-y-6">
                <div className="bg-white border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] rounded-xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#171717]/8">
                        <button
                            type="button"
                            onClick={() => setSelectedRecord(null)}
                            className="h-9 px-3.5 rounded-lg border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] text-[#171717] text-[13px] font-medium inline-flex items-center gap-2 transition-colors duration-150 cursor-pointer"
                        >
                            <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
                            <span>Kembali ke riwayat</span>
                        </button>
                        <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] tabular-nums">
                            {formatDate(selectedRecord.created_at)}
                        </span>
                    </div>

                    <div className="mt-5 mb-6">
                        <div className="flex items-center gap-2">
                            <h2
                                className="text-[20px] font-semibold tracking-[-0.015em] text-[#171717] select-none cursor-pointer inline-flex items-center gap-2"
                                onClick={handleHeaderClick}
                                title={devMode ? 'DevMode aktif' : `Klik ${10 - headerClickCount}x lagi untuk DevMode`}
                            >
                                <span>Detail proses</span>
                                {devMode && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20 font-['IBM_Plex_Mono',monospace] text-[11px] font-medium">
                                        <Unlock size={12} strokeWidth={1.5} aria-hidden="true" />
                                        DevMode
                                    </span>
                                )}
                            </h2>
                            {selectedRecord.username && (
                                <span className="font-['IBM_Plex_Mono',monospace] text-[11px] px-2 py-0.5 rounded bg-[#F4F4F5] text-[#525252] border border-[#171717]/8">
                                    {selectedRecord.username}
                                </span>
                            )}
                        </div>

                        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div className="bg-[#ECFDF5]/50 border border-[#16A34A]/20 rounded-lg p-3.5 flex items-start gap-3">
                                <span className="w-8 h-8 rounded-md bg-white border border-[#16A34A]/20 text-[#15803D] grid place-items-center shrink-0">
                                    <FileSpreadsheet size={16} strokeWidth={1.5} aria-hidden="true" />
                                </span>
                                <div className="min-w-0">
                                    <p className="text-[11px] font-medium text-[#15803D]">File Excel Ginee</p>
                                    <p className="font-['IBM_Plex_Mono',monospace] text-[12px] font-medium text-[#171717] truncate mt-0.5" title={selectedRecord.excel_filename}>
                                        {selectedRecord.excel_filename}
                                    </p>
                                </div>
                            </div>
                            {selectedRecord.pdf_filenames && selectedRecord.pdf_filenames.length > 0 && (
                                <div className="bg-[#FFF1F2]/50 border border-[#E11D48]/20 rounded-lg p-3.5 flex items-start gap-3">
                                    <span className="w-8 h-8 rounded-md bg-white border border-[#E11D48]/20 text-[#BE123C] grid place-items-center shrink-0">
                                        <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <p className="text-[11px] font-medium text-[#BE123C] tabular-nums">
                                            File PDF ({selectedRecord.pdf_filenames.length})
                                        </p>
                                        <div className="max-h-16 overflow-y-auto mt-0.5 space-y-0.5">
                                            {selectedRecord.pdf_filenames.map((filename, idx) => (
                                                <p key={idx} className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#171717] truncate" title={filename}>
                                                    {filename}
                                                </p>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Download Buttons */}
                        <div className="mt-4 flex flex-wrap gap-2 w-full">
                            <button
                                type="button"
                                onClick={() => handleDownload('excel', selectedRecord)}
                                disabled={Boolean(downloadingTypes['excel'])}
                                className="h-9 inline-flex items-center gap-2 px-3.5 bg-[#ECFDF5] hover:bg-[#D1FAE5] text-[#15803D] rounded-lg text-[13px] font-medium transition-colors duration-150 border border-[#16A34A]/20 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                            >
                                {downloadingTypes['excel'] ? (
                                    <RefreshCw size={15} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
                                ) : (
                                    <FileSpreadsheet size={15} strokeWidth={1.5} aria-hidden="true" />
                                )}
                                <span>{downloadingTypes['excel'] ? 'Mengunduh…' : 'Excel original'}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => handleDownload('pdf-original', selectedRecord)}
                                disabled={Boolean(downloadingTypes['pdf-original'])}
                                className="h-9 inline-flex items-center gap-2 px-3.5 bg-[#FFF1F2] hover:bg-[#FFE4E6] text-[#BE123C] rounded-lg text-[13px] font-medium transition-colors duration-150 border border-[#E11D48]/20 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                            >
                                {downloadingTypes['pdf-original'] ? (
                                    <RefreshCw size={15} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
                                ) : (
                                    <FileText size={15} strokeWidth={1.5} aria-hidden="true" />
                                )}
                                <span>{downloadingTypes['pdf-original'] ? 'Membuka…' : 'PDF original'}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => handleDownload('pdf-result', selectedRecord)}
                                disabled={Boolean(downloadingTypes['pdf-result'])}
                                className="h-9 inline-flex items-center gap-2 px-3.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[13px] font-medium transition-colors duration-150 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                            >
                                {downloadingTypes['pdf-result'] ? (
                                    <RefreshCw size={15} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
                                ) : (
                                    <Download size={15} strokeWidth={1.5} aria-hidden="true" />
                                )}
                                <span>{downloadingTypes['pdf-result'] ? 'Membuka…' : 'PDF hasil'}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => handleDownload('packing-list', selectedRecord)}
                                disabled={Boolean(downloadingTypes['packing-list'])}
                                className="h-9 inline-flex items-center gap-2 px-3.5 bg-[#171717] hover:bg-[#2E2E2E] text-white rounded-lg text-[13px] font-medium transition-colors duration-150 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                            >
                                {downloadingTypes['packing-list'] ? (
                                    <RefreshCw size={15} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
                                ) : (
                                    <ClipboardList size={15} strokeWidth={1.5} aria-hidden="true" />
                                )}
                                <span>{downloadingTypes['packing-list'] ? 'Menyiapkan…' : 'Packing List'}</span>
                            </button>
                            {(selectedRecord.matched_count > 0 || (selectedRecord.matched_awbs && selectedRecord.matched_awbs.length > 0)) && (
                                <button
                                    type="button"
                                    onClick={() => loadRecordDetails(selectedRecord, true)}
                                    className="h-9 inline-flex items-center gap-2 px-3.5 bg-white hover:bg-[#F4F4F5] text-[#171717] rounded-lg text-[13px] font-medium transition-colors duration-150 border border-[#171717]/15 cursor-pointer font-['IBM_Plex_Mono',monospace] tabular-nums ml-auto"
                                >
                                    <span>Lihat data resi ({selectedRecord.matched_awbs?.length ?? selectedRecord.matched_count})</span>
                                </button>
                            )}
                        </div>

                        {/* Modal implementation */}
                        {showMatchedModal && (selectedRecord.matched_awbs || detailLoading) && createPortal(
                            <div className="fixed inset-0 w-screen h-screen bg-[#171717]/40 backdrop-blur-sm z-[99999] flex items-center justify-center p-4" onClick={() => setShowMatchedModal(false)}>
                                <div className="bg-white rounded-2xl w-full max-w-2xl overflow-hidden border border-[#171717]/10 shadow-[0_16px_40px_rgba(0,0,0,0.14)] flex flex-col max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
                                    <div className="px-6 py-4 border-b border-[#171717]/10 flex flex-wrap justify-between items-center gap-3 bg-[#FAFAFA]">
                                        <h3 className="text-[16px] font-semibold text-[#171717]">Data berhasil diproses</h3>
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const pdfDefaultName = (selectedRecord.pdf_filenames && selectedRecord.pdf_filenames.length > 0)
                                                        ? selectedRecord.pdf_filenames.join(', ')
                                                        : '-';
                                                    const text = selectedRecord.matched_awbs?.map((item: any) => {
                                                        let parsed = item;
                                                        if (typeof item === 'string' && item.startsWith('{')) {
                                                            try { parsed = JSON.parse(item); } catch(e) {}
                                                        }
                                                        const isObj = typeof parsed === 'object' && parsed !== null;
                                                        const rawAwb = isObj ? parsed.awb : parsed;
                                                        const id_pesanan = isObj ? parsed.id_pesanan : '-';
                                                        const pdfName = (isObj && (parsed.pdf_name || parsed.pdf_filename))
                                                            ? (parsed.pdf_name || parsed.pdf_filename)
                                                            : pdfDefaultName;
                                                        const awb = resolveAwbResi(rawAwb, id_pesanan, pdfName);
                                                        return `${id_pesanan}\t${awb}\t${pdfName}`;
                                                    }).join('\n') || '';
                                                    navigator.clipboard.writeText(text);
                                                    setIsCopiedModalData(true);
                                                    setTimeout(() => setIsCopiedModalData(false), 2000);
                                                }}
                                                className={`h-9 px-3 rounded-lg text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-1.5 cursor-pointer ${
                                                    isCopiedModalData
                                                        ? 'bg-[#16A34A] text-white'
                                                        : 'border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] text-[#171717]'
                                                }`}
                                            >
                                                {isCopiedModalData ? (
                                                    <>
                                                        <Check size={14} strokeWidth={1.5} aria-hidden="true" />
                                                        <span>Tersalin</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
                                                        <span>Copy data</span>
                                                    </>
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const pdfList = selectedRecord.pdf_filenames || [];
                                                    if (pdfList.length === 0) {
                                                        alert('Tidak ada nama file PDF pada proses ini.');
                                                        return;
                                                    }
                                                    navigator.clipboard.writeText(pdfList.join('\n'));
                                                    setIsCopiedPdfModalData(true);
                                                    setTimeout(() => setIsCopiedPdfModalData(false), 2000);
                                                }}
                                                className={`h-9 px-3 rounded-lg text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-1.5 font-['IBM_Plex_Mono',monospace] tabular-nums cursor-pointer ${
                                                    isCopiedPdfModalData
                                                        ? 'bg-[#16A34A] text-white'
                                                        : 'border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] text-[#171717]'
                                                }`}
                                            >
                                                <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
                                                <span>
                                                    {isCopiedPdfModalData
                                                        ? 'Nama PDF disalin'
                                                        : `Copy PDF (${selectedRecord.pdf_filenames?.length || 0})`}
                                                </span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setShowMatchedModal(false)}
                                                aria-label="Tutup"
                                                className="w-8 h-8 text-[#737373] hover:text-[#171717] hover:bg-[#F4F4F5] rounded-lg grid place-items-center transition-colors duration-150 cursor-pointer"
                                            >
                                                <X size={16} strokeWidth={1.5} aria-hidden="true" />
                                            </button>
                                        </div>
                                    </div>
                                    <div className="p-5 overflow-y-auto">
                                        <table className="w-full text-left border-collapse text-[13px]">
                                            <thead>
                                                <tr className="bg-[#FAFAFA] border-b border-[#171717]/10 text-[12px] font-medium text-[#525252]">
                                                    <th className="py-2.5 px-3">ID Pesanan</th>
                                                    <th className="py-2.5 px-3">AWB / Resi</th>
                                                    <th className="py-2.5 px-3">Nama File PDF</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-[#171717]/8">
                                                {(selectedRecord.matched_awbs || []).map((item: any, idx: number) => {
                                                    let parsed = item;
                                                    if (typeof item === 'string' && item.startsWith('{')) {
                                                        try { parsed = JSON.parse(item); } catch(e) {}
                                                    }
                                                    const isObj = typeof parsed === 'object' && parsed !== null;
                                                    const idPesanan = isObj ? parsed.id_pesanan : '-';
                                                    const pdfName = (isObj && (parsed.pdf_name || parsed.pdf_filename))
                                                        ? (parsed.pdf_name || parsed.pdf_filename)
                                                        : ((selectedRecord.pdf_filenames && selectedRecord.pdf_filenames.length > 0) ? selectedRecord.pdf_filenames.join(', ') : '-');
                                                    const awbStr = resolveAwbResi(isObj ? parsed.awb : parsed, idPesanan, pdfName);
                                                    return (
                                                        <tr key={idx} className="hover:bg-[#FAFAFA] transition-colors duration-150">
                                                            <td className="py-2.5 px-3 font-['IBM_Plex_Mono',monospace] text-[#171717] font-medium tabular-nums">{idPesanan}</td>
                                                            <td className="py-2.5 px-3 font-['IBM_Plex_Mono',monospace] text-[#525252] tabular-nums">{awbStr}</td>
                                                            <td className="py-2.5 px-3 font-['IBM_Plex_Mono',monospace] text-[#525252] truncate max-w-xs" title={pdfName}>{pdfName}</td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>,
                            document.body
                        )}

                        {(() => {
                            const isOwner = selectedRecord.username === user?.username;
                            const timeElapsed = Date.now() - new Date(selectedRecord.created_at).getTime();
                            const timeRemainingMs = (120 * 60 * 1000) - timeElapsed;
                            const timeRemainingMins = Math.floor(timeRemainingMs / (60 * 1000));
                            const canUserDelete = isOwner && timeRemainingMins > 0;
                            const isSameJakartaDay = getJakartaDateStr(selectedRecord.created_at) === getJakartaDateStr(Date.now());
                            const canSameDayCancel = Boolean(user?.username) && isSameJakartaDay && !canUserDelete && !devMode;

                            if (canUserDelete && !devMode) {
                                return (
                                    <div className="mt-4 pt-4 border-t border-[#171717]/8">
                                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between bg-[#FEF2F2] px-4 py-3 rounded-lg border border-[#DC2626]/20 gap-3">
                                            <div>
                                                <p className="text-[13px] font-semibold text-[#991B1B]">Hapus riwayat ini</p>
                                                <p className="text-[12px] text-[#B91C1C] mt-0.5 tabular-nums">
                                                    Opsi ini tersedia selama {timeRemainingMins} menit ke depan dan akan menghapus data permanen
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => handleUserDelete(selectedRecord)}
                                                disabled={deleteLoading}
                                                className="h-9 px-3.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-lg text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 disabled:opacity-50 touch-manipulation whitespace-nowrap cursor-pointer"
                                            >
                                                <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                                                <span>{deleteLoading ? 'Menghapus…' : 'Hapus permanen'}</span>
                                            </button>
                                        </div>
                                    </div>
                                );
                            }

                            if (canSameDayCancel) {
                                return (
                                    <div className="mt-4 pt-4 border-t border-[#171717]/8">
                                        <div className="bg-[#FEF2F2] px-4 py-3 rounded-lg border border-[#DC2626]/20 space-y-3">
                                            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                                                <div>
                                                    <p className="text-[13px] font-semibold text-[#991B1B]">Batalkan batch hari ini</p>
                                                    <p className="text-[12px] text-[#B91C1C] mt-0.5">
                                                        Khusus batch hari ini. Menghapus riwayat, data duplikat, dan arsip R2 dengan verifikasi password.
                                                    </p>
                                                </div>
                                                {!showAdminCancelConfirm && (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setShowAdminCancelConfirm(true);
                                                            setAdminCancelError('');
                                                        }}
                                                        disabled={deleteLoading}
                                                        className="h-9 px-3.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-lg text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 disabled:opacity-50 touch-manipulation whitespace-nowrap cursor-pointer"
                                                    >
                                                        <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                                                        <span>Batalkan &amp; hapus</span>
                                                    </button>
                                                )}
                                            </div>

                                            {showAdminCancelConfirm && (
                                                <form onSubmit={handleAdminTodayCancelSubmit} className="pt-2 border-t border-[#DC2626]/15 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                                                    <input
                                                        type="password"
                                                        value={adminCancelPassword}
                                                        onChange={(e) => {
                                                            setAdminCancelPassword(e.target.value);
                                                            setAdminCancelError('');
                                                        }}
                                                        placeholder={`Masukkan password ${user?.username || 'Admin'}…`}
                                                        autoFocus
                                                        className="flex-1 h-9 px-3 rounded-lg border border-[#DC2626]/30 bg-white text-[13px] text-[#171717] placeholder:text-[#737373] outline-none focus:border-[#DC2626]"
                                                    />
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            type="submit"
                                                            disabled={adminCancelVerifying || deleteLoading || !adminCancelPassword}
                                                            className="h-9 px-3.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-lg text-[13px] font-medium transition-colors duration-150 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                                                        >
                                                            {adminCancelVerifying || deleteLoading ? 'Memproses…' : 'Konfirmasi hapus'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setShowAdminCancelConfirm(false);
                                                                setAdminCancelPassword('');
                                                                setAdminCancelError('');
                                                            }}
                                                            disabled={adminCancelVerifying || deleteLoading}
                                                            className="h-9 px-3 rounded-lg border border-[#171717]/15 bg-white text-[13px] font-medium text-[#525252] hover:bg-[#F5F5F5] whitespace-nowrap cursor-pointer"
                                                        >
                                                            Batal
                                                        </button>
                                                    </div>
                                                </form>
                                            )}

                                            {adminCancelError && (
                                                <p className="text-[12px] font-medium text-[#DC2626]">{adminCancelError}</p>
                                            )}
                                        </div>
                                    </div>
                                );
                            }
                            return null;
                        })()}

                        {devMode && (
                            <div className="mt-4 pt-4 border-t border-[#171717]/8">
                                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between bg-[#FEF2F2] px-4 py-3 rounded-lg border border-[#DC2626]/20 gap-3">
                                    <div className="flex items-start gap-2.5">
                                        <AlertTriangle size={16} strokeWidth={1.5} className="text-[#DC2626] shrink-0 mt-0.5" aria-hidden="true" />
                                        <div>
                                            <p className="text-[13px] font-semibold text-[#991B1B]">DevMode: Hapus record Supabase</p>
                                            <p className="text-[12px] text-[#B91C1C] mt-0.5">
                                                Hanya menghapus record dari database Supabase. Backup lokal tidak terpengaruh
                                            </p>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handlePermanentDelete(selectedRecord)}
                                        disabled={deleteLoading}
                                        className="h-9 px-3.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-lg text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 disabled:opacity-50 touch-manipulation whitespace-nowrap cursor-pointer"
                                    >
                                        <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                                        <span>{deleteLoading ? 'Menghapus…' : 'Hapus permanen'}</span>
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Stats Summary */}
                    <div className="border-t border-[#171717]/8 pt-5 mb-5">
                        <p className="text-[13px] font-semibold text-[#171717] mb-3">Hasil perbandingan</p>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="bg-[#ECFDF5]/60 border border-[#16A34A]/20 rounded-lg p-3.5">
                                <div className="font-['IBM_Plex_Mono',monospace] text-[22px] font-semibold text-[#15803D] tabular-nums">{selectedRecord.matched_count}</div>
                                <div className="text-[12px] font-medium text-[#15803D]/80 mt-0.5">Match</div>
                            </div>
                            <div className="bg-[#FFFBEB]/70 border border-[#D97706]/25 rounded-lg p-3.5">
                                <div className="font-['IBM_Plex_Mono',monospace] text-[22px] font-semibold text-[#B45309] tabular-nums">{selectedRecord.unmatched_excel_count}</div>
                                <div className="text-[12px] font-medium text-[#B45309]/85 mt-0.5">Excel only</div>
                            </div>
                            <div className="bg-[#FEF2F2]/70 border border-[#DC2626]/20 rounded-lg p-3.5">
                                <div className="font-['IBM_Plex_Mono',monospace] text-[22px] font-semibold text-[#DC2626] tabular-nums">{selectedRecord.unmatched_pdf_count}</div>
                                <div className="text-[12px] font-medium text-[#DC2626]/85 mt-0.5">PDF only</div>
                            </div>
                        </div>
                    </div>

                    {/* Tabs & AWB Lists */}
                    <div className="border border-[#171717]/10 rounded-xl overflow-hidden">
                        <div className="px-4 py-2.5 bg-[#FAFAFA] border-b border-[#171717]/8 flex flex-wrap items-center justify-between gap-2">
                            <div className="inline-flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => setActiveTab('matched')}
                                    className={`h-8 px-3 text-[13px] font-medium rounded-md transition-colors duration-150 font-['IBM_Plex_Mono',monospace] tabular-nums cursor-pointer ${
                                        activeTab === 'matched' ? 'bg-white text-[#171717] border border-[#171717]/12 shadow-[0_1px_2px_rgba(0,0,0,0.03)]' : 'text-[#737373] hover:text-[#171717]'
                                    }`}
                                >
                                    Match ({selectedRecord.matched_awbs?.length || 0})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setActiveTab('unmatched_excel')}
                                    className={`h-8 px-3 text-[13px] font-medium rounded-md transition-colors duration-150 font-['IBM_Plex_Mono',monospace] tabular-nums cursor-pointer ${
                                        activeTab === 'unmatched_excel' ? 'bg-white text-[#171717] border border-[#171717]/12 shadow-[0_1px_2px_rgba(0,0,0,0.03)]' : 'text-[#737373] hover:text-[#171717]'
                                    }`}
                                >
                                    Excel only ({selectedRecord.unmatched_excel_awbs?.length || 0})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setActiveTab('unmatched_pdf')}
                                    className={`h-8 px-3 text-[13px] font-medium rounded-md transition-colors duration-150 font-['IBM_Plex_Mono',monospace] tabular-nums cursor-pointer ${
                                        activeTab === 'unmatched_pdf' ? 'bg-white text-[#171717] border border-[#171717]/12 shadow-[0_1px_2px_rgba(0,0,0,0.03)]' : 'text-[#737373] hover:text-[#171717]'
                                    }`}
                                >
                                    PDF only ({selectedRecord.unmatched_pdf_awbs?.length || 0})
                                </button>
                            </div>
                            <div className="flex items-center gap-2">
                                {copyMessage && (
                                    <span className="text-[12px] text-[#15803D] font-medium">{copyMessage}</span>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        const list = activeTab === 'matched' ? selectedRecord.matched_awbs :
                                            activeTab === 'unmatched_excel' ? selectedRecord.unmatched_excel_awbs :
                                                selectedRecord.unmatched_pdf_awbs;
                                        copyToClipboard(list || [], activeTab);
                                    }}
                                    className="h-8 px-2.5 text-[#525252] hover:text-[#171717] hover:bg-white border border-transparent hover:border-[#171717]/12 rounded-md transition-colors duration-150 inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer"
                                    title="Salin daftar"
                                >
                                    <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
                                    <span>Salin</span>
                                </button>
                            </div>
                        </div>

                        <div className="max-h-56 overflow-y-auto bg-white">
                            {(() => {
                                const list = activeTab === 'matched' ? selectedRecord.matched_awbs :
                                    activeTab === 'unmatched_excel' ? selectedRecord.unmatched_excel_awbs :
                                        selectedRecord.unmatched_pdf_awbs;

                                if (detailLoading && list === undefined) {
                                    return <p className="text-[#737373] text-[13px] py-8 text-center">Memuat daftar AWB…</p>;
                                }

                                if (!list || list.length === 0) {
                                    return <p className="text-[#737373] text-[13px] py-8 text-center">Tidak ada data pada tab ini</p>;
                                }

                                return (
                                    <div className="divide-y divide-[#171717]/6">
                                        {activeTab === 'matched' && list.length > 0 && typeof list[0] === 'object' && (
                                            <div className="grid grid-cols-2 gap-4 px-4 py-2 text-[12px] font-medium text-[#525252] bg-[#FAFAFA] sticky top-0 border-b border-[#171717]/8">
                                                <div>AWB / Resi</div>
                                                <div>ID Pesanan</div>
                                            </div>
                                        )}
                                        {list.map((item: any, idx: number) => {
                                            const isObj = typeof item === 'object' && item !== null;
                                            const idPesanan = isObj ? item.id_pesanan : null;
                                            const awbStr = resolveAwbResi(isObj ? item.awb : item, idPesanan, selectedRecord.pdf_filenames?.join(', '));

                                            return (
                                                <div key={idx} className="grid grid-cols-2 gap-4 text-[12px] py-2 px-4 font-['IBM_Plex_Mono',monospace] text-[#525252] hover:bg-[#FAFAFA] transition-colors duration-150 tabular-nums">
                                                    <div className="truncate">{awbStr || '-'}</div>
                                                    {idPesanan && <div className="text-[#171717] font-medium truncate">{idPesanan}</div>}
                                                </div>
                                            );
                                        })}
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    // LIST VIEW
    // FIX: Always calculate totalPages from totalRecords so pagination works under date+search
    const totalPages = Math.ceil(totalRecords / rowsPerPage);

    return (
        <div className="space-y-6">
            {/* Header Halaman */}
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-2 border-b border-[#171717]/8">
                <div>
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                        <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20">
                            Arsip Batch
                        </span>
                        <span className="font-['IBM_Plex_Mono',monospace] text-[11px] text-[#525252] tabular-nums">
                            {totalRecords.toLocaleString('id-ID')} rekaman
                        </span>
                    </div>
                    <h1
                        className="text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-[#171717] flex flex-wrap items-center gap-2.5 cursor-pointer"
                        onClick={handleHeaderClick}
                    >
                        <span>Riwayat Proses Label</span>
                        {devMode && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20 font-['IBM_Plex_Mono',monospace] text-[11px] font-medium">
                                <Unlock size={12} strokeWidth={1.5} aria-hidden="true" />
                                DevMode
                            </span>
                        )}
                    </h1>
                    <p className="mt-1 text-[14px] text-[#525252]">
                        {selectedDate
                            ? `Arsip pengolahan label pada ${new Date(selectedDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })}`
                            : 'Menampilkan riwayat 3 bulan terakhir (otomatis terhapus setelah 90 hari)'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={() => {
                            setRefreshing(true);
                            setRefreshTrigger(t => t + 1);
                            setTimeout(() => setRefreshing(false), 1200);
                        }}
                        className="h-9 px-3.5 rounded-lg border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] text-[#171717] text-[13px] font-medium inline-flex items-center gap-2 transition-colors duration-150 shadow-[0_1px_2px_rgba(0,0,0,0.03)] cursor-pointer"
                        title="Muat ulang data riwayat"
                    >
                        <RefreshCw size={15} strokeWidth={1.5} className={`text-[#525252] ${refreshing ? 'animate-spin text-blue-600' : ''}`} aria-hidden="true" />
                        <span>Refresh</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => {
                            setHasUnmatched(prev => !prev);
                            setCurrentPage(1);
                        }}
                        className={`h-9 px-3.5 rounded-lg text-[13px] font-medium inline-flex items-center gap-2 transition-colors duration-150 cursor-pointer border ${
                            hasUnmatched
                                ? 'bg-[#FFFBEB] text-[#B45309] border-[#D97706]/35'
                                : 'bg-white hover:bg-[#F4F4F5] text-[#525252] hover:text-[#171717] border-[#171717]/12 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                        }`}
                    >
                        <AlertTriangle size={15} strokeWidth={1.5} className={hasUnmatched ? 'text-[#D97706]' : 'text-[#737373]'} aria-hidden="true" />
                        <span>{hasUnmatched ? 'Filter unmatched: Aktif' : 'Hanya unmatched'}</span>
                    </button>
                </div>
            </div>

            {/* Filter & Search Controls */}
            <div className="bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-5 space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                    {/* Search Input Bar */}
                    <div className="lg:col-span-7 flex items-start gap-2">
                        <div className="relative flex-1">
                            <Search size={16} strokeWidth={1.5} className="absolute left-3.5 top-3 text-[#737373] pointer-events-none" aria-hidden="true" />
                            {isMultiSearch ? (
                                <textarea
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder="Masukkan beberapa ID pesanan atau AWB (pisahkan dengan baris baru/koma)…"
                                    className="w-full bg-[#FAFAFA] focus:bg-white border border-[#171717]/20 rounded-lg pl-10 pr-9 py-2.5 text-[13px] font-medium text-[#171717] placeholder:text-[#737373] placeholder:font-normal focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 resize-none h-24 outline-none transition-colors duration-150"
                                />
                            ) : (
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder={`Cari ${searchCategory === 'all' ? 'nama file, PDF, atau AWB' : searchCategory === 'excel' ? 'nama Excel' : searchCategory === 'pdf' ? 'nama PDF' : 'AWB'}…`}
                                    className="w-full h-10 bg-[#FAFAFA] focus:bg-white border border-[#171717]/20 rounded-lg pl-10 pr-9 text-[13px] font-medium text-[#171717] placeholder:text-[#737373] placeholder:font-normal focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 outline-none transition-colors duration-150"
                                />
                            )}
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery('')}
                                    aria-label="Hapus pencarian"
                                    className="absolute right-2 top-2 w-6 h-6 rounded text-[#737373] hover:text-[#171717] hover:bg-[#F4F4F5] grid place-items-center transition-colors duration-150 cursor-pointer"
                                >
                                    <X size={14} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => setIsMultiSearch(!isMultiSearch)}
                            className={`h-10 px-3.5 rounded-lg text-[12px] font-medium transition-colors duration-150 border shrink-0 cursor-pointer ${
                                isMultiSearch
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-[#525252] border-[#171717]/15 hover:bg-[#FAFAFA] hover:text-[#171717]'
                            }`}
                            title={isMultiSearch ? 'Pindah ke pencarian tunggal' : 'Pindah ke pencarian banyak sekaligus'}
                        >
                            {isMultiSearch ? 'Multi-ID' : 'Single'}
                        </button>
                    </div>

                    {/* Category Dropdown & Date Picker */}
                    <div className="lg:col-span-5 grid grid-cols-2 gap-3">
                        <div className="relative">
                            <select
                                value={searchCategory}
                                onChange={(e) => {
                                    setSearchCategory(e.target.value as any);
                                    setCurrentPage(1);
                                }}
                                className="w-full h-10 bg-[#FAFAFA] focus:bg-white border border-[#171717]/20 rounded-lg pl-3.5 pr-8 text-[13px] font-medium text-[#171717] focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 appearance-none cursor-pointer outline-none"
                            >
                                <option value="all">Semua kategori</option>
                                <option value="excel">Nama Excel</option>
                                <option value="pdf">Nama PDF</option>
                                <option value="awb">AWB / Order ID</option>
                            </select>
                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[#737373]">
                                <ChevronDown size={15} strokeWidth={1.5} aria-hidden="true" />
                            </div>
                        </div>

                        <div
                            className="relative h-10 bg-[#FAFAFA] hover:bg-white border border-[#171717]/20 rounded-lg px-3.5 hover:border-[#171717]/35 transition-colors duration-150 cursor-pointer flex items-center justify-between gap-2"
                            onClick={() => (document.getElementById('date-picker-history') as any)?.showPicker()}
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <Calendar size={15} strokeWidth={1.5} className="text-blue-600 shrink-0" aria-hidden="true" />
                                <span className="text-[13px] font-medium text-[#171717] truncate">
                                    {selectedDate ? new Date(selectedDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Semua tanggal'}
                                </span>
                            </div>
                            <input
                                id="date-picker-history"
                                type="date"
                                min={getRetentionMinDateStr()}
                                value={selectedDate}
                                onChange={(e) => {
                                    setSelectedDate(e.target.value);
                                    setCurrentPage(1);
                                }}
                                className="absolute inset-0 opacity-0 cursor-pointer"
                            />
                            {selectedDate && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedDate('');
                                    }}
                                    aria-label="Hapus filter tanggal"
                                    className="w-5 h-5 rounded hover:bg-[#F4F4F5] text-[#737373] hover:text-[#171717] grid place-items-center transition-colors z-10 cursor-pointer"
                                >
                                    <X size={13} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {/* Sub Option Bar */}
                <div className="flex items-center justify-between pt-3 border-t border-[#171717]/8">
                    {!isMultiSearch && (
                        <button
                            type="button"
                            onClick={() => setExactMatch(!exactMatch)}
                            className="inline-flex items-center gap-2.5 cursor-pointer select-none"
                        >
                            <span
                                className={`w-9 h-5 rounded-full p-0.5 transition-colors duration-150 flex items-center ${
                                    exactMatch ? 'bg-blue-600' : 'bg-[#171717]/20'
                                }`}
                            >
                                <span
                                    className={`w-4 h-4 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                                        exactMatch ? 'translate-x-4' : 'translate-x-0'
                                    }`}
                                />
                            </span>
                            <span className="text-[13px] font-medium text-[#525252]">
                                Pencocokan persis (Exact match)
                            </span>
                        </button>
                    )}

                    {loading && (
                        <div className="flex items-center gap-2 text-blue-600 ml-auto">
                            <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                            <span className="text-[12px] font-medium">Memuat data…</span>
                        </div>
                    )}
                </div>
            </div>

            {quickCardToast && (
                <div className="fixed bottom-6 right-6 z-[99999] bg-[#171717] text-white px-4 py-2.5 rounded-xl shadow-[0_8px_24px_rgba(0,0,0,0.16)] flex items-center gap-2 text-[13px] font-medium">
                    <CheckCircle2 size={16} strokeWidth={1.5} className="text-[#4ADE80] shrink-0" aria-hidden="true" />
                    <span>{quickCardToast}</span>
                </div>
            )}

            {/* List / Cards Container */}
            <div className="bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-5">
                {loading ? (
                    <div className="flex flex-col items-center justify-center py-16">
                        <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mb-3" />
                        <p className="text-[13px] font-medium text-[#525252]">Mengambil data riwayat…</p>
                    </div>
                ) : history.length === 0 ? (
                    <div className="py-12 px-4 text-center">
                        <div className="w-12 h-12 rounded-xl bg-[#FAFAFA] border border-[#171717]/10 text-[#737373] grid place-items-center mx-auto mb-3">
                            <Database size={22} strokeWidth={1.5} aria-hidden="true" />
                        </div>
                        <h3 className="text-[15px] font-semibold text-[#171717]">Tidak ada data riwayat</h3>
                        <p className="text-[13px] text-[#737373] mt-1 max-w-md mx-auto leading-relaxed">
                            {hasUnmatched
                                ? 'Semua proses pada periode ini sudah 100% cocok (tidak ada unmatched)'
                                : searchQuery
                                    ? 'Tidak ada arsip riwayat yang cocok dengan kata kunci pencarian Anda'
                                    : 'Belum ada arsip riwayat pada tanggal yang dipilih'}
                        </p>
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {history.map((record) => (
                            <div
                                key={record.id}
                                onClick={() => loadRecordDetails(record, false)}
                                className="bg-white hover:bg-[#FAFAFA] border border-[#171717]/10 hover:border-blue-600/35 rounded-xl p-4 transition-colors duration-150 cursor-pointer flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                            >
                                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                                    <div className="w-10 h-10 rounded-lg bg-[#ECFDF5] border border-[#16A34A]/20 text-[#15803D] grid place-items-center shrink-0">
                                        <FileSpreadsheet size={18} strokeWidth={1.5} aria-hidden="true" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2 flex-wrap mb-1">
                                            <h4 className="font-semibold text-[#171717] text-[14px] truncate" title={record.excel_filename}>
                                                {record.excel_filename}
                                            </h4>
                                            <span className="font-['IBM_Plex_Mono',monospace] bg-[#F4F4F5] text-[#525252] border border-[#171717]/8 text-[11px] font-medium px-2 py-0.5 rounded tabular-nums shrink-0">
                                                {new Date(record.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                                            </span>
                                        </div>

                                        <div className="space-y-0.5">
                                            {record.pdf_filenames && record.pdf_filenames.slice(0, 2).map((pdf, idx) => (
                                                <p key={idx} className="text-[12px] font-['IBM_Plex_Mono',monospace] text-[#525252] truncate flex items-center gap-1.5" title={pdf}>
                                                    <FileText size={13} strokeWidth={1.5} className="text-[#BE123C] shrink-0" aria-hidden="true" />
                                                    <span className="truncate">{pdf}</span>
                                                </p>
                                            ))}
                                            {record.pdf_filenames && record.pdf_filenames.length > 2 && (
                                                <p className="font-['IBM_Plex_Mono',monospace] text-[11px] text-blue-600 font-medium pt-0.5">
                                                    + {record.pdf_filenames.length - 2} file PDF lainnya
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center gap-2 self-end lg:self-center shrink-0 flex-wrap">
                                    {/* Quick Actions per Card */}
                                    {record.pdf_filenames && record.pdf_filenames.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                navigator.clipboard.writeText(record.pdf_filenames.join('\n'));
                                                setQuickCardToast(`${record.pdf_filenames.length} nama file PDF berhasil disalin`);
                                                setTimeout(() => setQuickCardToast(null), 2500);
                                            }}
                                            title="Salin semua nama file PDF di proses ini"
                                            className="h-8 px-2.5 bg-white hover:bg-[#FFF1F2] text-[#BE123C] rounded-lg text-[12px] font-medium transition-colors duration-150 border border-[#E11D48]/25 inline-flex items-center gap-1.5 cursor-pointer"
                                        >
                                            <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
                                            <span className="hidden sm:inline">Salin PDF</span>
                                        </button>
                                    )}

                                    {(record.matched_count > 0 || (record.matched_awbs && record.matched_awbs.length > 0)) && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                loadRecordDetails(record, true);
                                            }}
                                            title="Lihat & salin data resi/pesanan"
                                            className="h-8 px-2.5 bg-white hover:bg-[#F4F4F5] text-[#171717] rounded-lg text-[12px] font-medium transition-colors duration-150 border border-[#171717]/15 inline-flex items-center gap-1.5 cursor-pointer font-['IBM_Plex_Mono',monospace] tabular-nums"
                                        >
                                            <ClipboardList size={14} strokeWidth={1.5} aria-hidden="true" />
                                            <span className="hidden sm:inline">Resi ({record.matched_awbs?.length ?? record.matched_count})</span>
                                        </button>
                                    )}

                                    <span className="bg-[#ECFDF5] text-[#15803D] border border-[#16A34A]/20 text-[12px] font-medium px-2.5 py-1 rounded-md font-['IBM_Plex_Mono',monospace] tabular-nums">
                                        {record.matched_count} match
                                    </span>
                                    {record.unmatched_excel_count > 0 && (
                                        <span className="bg-[#FFFBEB] text-[#B45309] border border-[#D97706]/25 text-[12px] font-medium px-2.5 py-1 rounded-md font-['IBM_Plex_Mono',monospace] tabular-nums">
                                            {record.unmatched_excel_count} Excel
                                        </span>
                                    )}
                                    {record.unmatched_pdf_count > 0 && (
                                        <span className="bg-[#FEF2F2] text-[#DC2626] border border-[#DC2626]/20 text-[12px] font-medium px-2.5 py-1 rounded-md font-['IBM_Plex_Mono',monospace] tabular-nums">
                                            {record.unmatched_pdf_count} PDF
                                        </span>
                                    )}

                                    <div className="w-8 h-8 rounded-lg bg-[#FAFAFA] border border-[#171717]/8 text-[#737373] grid place-items-center">
                                        <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" />
                                    </div>
                                </div>
                            </div>
                        ))}

                        {/* Pagination Controls */}
                        {(totalPages > 1 || totalRecords > 0) && (
                            <div className="pt-4 mt-4 flex items-center justify-between border-t border-[#171717]/8 gap-3 flex-wrap">
                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                    disabled={currentPage === 1}
                                    className="h-9 px-3.5 text-[13px] font-medium bg-white hover:bg-[#F4F4F5] border border-[#171717]/12 rounded-lg text-[#171717] transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                    <ChevronLeft size={15} strokeWidth={1.5} aria-hidden="true" />
                                    <span>Prev</span>
                                </button>

                                <div className="flex items-center gap-3">
                                    <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#525252] tabular-nums">
                                        Halaman {currentPage} / {totalPages || 1}
                                    </span>
                                    <select
                                        value={rowsPerPage}
                                        onChange={(e) => {
                                            setRowsPerPage(Number(e.target.value));
                                            setCurrentPage(1);
                                        }}
                                        className="h-9 text-[12px] font-medium pl-3 pr-7 border border-[#171717]/15 rounded-lg bg-white text-[#171717] focus:outline-none focus:border-blue-600 cursor-pointer font-['IBM_Plex_Mono',monospace]"
                                    >
                                        {PAGE_SIZE_OPTIONS.map(n => (
                                            <option key={n} value={n}>{n} / hal</option>
                                        ))}
                                    </select>
                                </div>

                                <button
                                    type="button"
                                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                    disabled={currentPage === totalPages || totalPages === 0}
                                    className="h-9 px-3.5 text-[13px] font-medium bg-white hover:bg-[#F4F4F5] border border-[#171717]/12 rounded-lg text-[#171717] transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                    <span>Next</span>
                                    <ChevronRight size={15} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default OrderHistory;
