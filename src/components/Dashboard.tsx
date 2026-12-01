import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  CalendarDays,
  RefreshCw,
  Search,
  X,
  Coffee,
  ArrowUpRight,
  Package,
  CheckCircle2,
  Clock,
  XCircle,
} from 'lucide-react';
import { supabase } from '../supabaseClient';

interface DashboardProps {
  user?: any;
  orders?: any[];
  connected?: boolean;
  onSwitchView?: (view: 'landing' | 'login') => void;
}

interface DailyStats {
  total_orders: number;
  total_sent: number;
  total_pending: number;
  total_cancel: number;
  last_updated: string;
}

interface ProcessedItem {
  id: string;
  order_id: string;
  awb: string;
  processed_at: string;
  excel_filename: string;
}

interface HistoryBatch {
  id?: string;
  excel_filename: string;
  pdf_filenames?: string[];
  matched_count?: number;
  created_at?: string;
  username?: string;
}

const STAT_CARDS = [
  {
    key: 'processed',
    label: 'Total diproses',
    icon: Package,
    iconWell: 'bg-blue-50 border-blue-600/20 text-blue-700',
    accentText: 'text-blue-700',
  },
  {
    key: 'shipped',
    label: 'Dikirim hari ini',
    icon: CheckCircle2,
    iconWell: 'bg-[#ECFDF5] border-[#16A34A]/20 text-[#15803D]',
    accentText: 'text-[#15803D]',
  },
  {
    key: 'pending',
    label: 'Pending',
    icon: Clock,
    iconWell: 'bg-[#FFFBEB] border-[#D97706]/25 text-[#B45309]',
    accentText: 'text-[#B45309]',
  },
  {
    key: 'cancelled',
    label: 'Cancel',
    icon: XCircle,
    iconWell: 'bg-[#FEF2F2] border-[#DC2626]/20 text-[#DC2626]',
    accentText: 'text-[#DC2626]',
  },
] as const;

const STATUS_LEGEND = [
  { key: 'shipped', label: 'Dikirim', dot: 'bg-[#16A34A]' },
  { key: 'pending', label: 'Pending', dot: 'bg-[#D97706]' },
  { key: 'cancelled', label: 'Cancel', dot: 'bg-[#DC2626]' },
] as const;

function toLocalDateStr(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '';
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().split('T')[0];
}

function getTodayDateString(): string {
  return toLocalDateStr(new Date());
}

/** Grafik batang riil per jam dari catatan batch `label_process_history` pada tanggal terpilih. */
function HourlyBatchChart({
  batches,
}: {
  batches: HistoryBatch[];
}) {
  const [hoverHour, setHoverHour] = useState<number | null>(null);

  const hourlyBuckets = useMemo(() => {
    const map = new Map<number, { count: number; batches: number }>();
    for (const b of batches) {
      if (!b.created_at) continue;
      const d = new Date(b.created_at);
      if (Number.isNaN(d.getTime())) continue;
      const h = d.getHours();
      const prev = map.get(h) || { count: 0, batches: 0 };
      map.set(h, {
        count: prev.count + (Number(b.matched_count) || 0),
        batches: prev.batches + 1,
      });
    }

    const activeHours = Array.from(map.keys());
    const minHour = activeHours.length > 0 ? Math.min(7, ...activeHours) : 7;
    const maxHour = activeHours.length > 0 ? Math.max(18, ...activeHours) : 18;

    const list: { hour: number; label: string; count: number; batches: number }[] = [];
    for (let h = minHour; h <= maxHour; h++) {
      const val = map.get(h) || { count: 0, batches: 0 };
      list.push({
        hour: h,
        label: String(h).padStart(2, '0'),
        count: val.count,
        batches: val.batches,
      });
    }
    return list;
  }, [batches]);

  const maxCount = useMemo(
    () => Math.max(...hourlyBuckets.map((b) => b.count), 1),
    [hourlyBuckets]
  );

  const peakHour = useMemo(() => {
    let best = -1;
    let bestVal = 0;
    for (const b of hourlyBuckets) {
      if (b.count > bestVal) {
        bestVal = b.count;
        best = b.hour;
      }
    }
    return best;
  }, [hourlyBuckets]);

  const totalBatchMatches = useMemo(
    () => hourlyBuckets.reduce((acc, b) => acc + b.count, 0),
    [hourlyBuckets]
  );

  if (batches.length === 0 || totalBatchMatches === 0) {
    return (
      <div className="mt-6 h-52 rounded-lg border border-dashed border-[#171717]/12 bg-[#FAFAFA] grid place-items-center px-4 text-center">
        <div>
          <p className="text-[13px] font-medium text-[#525252]">
            Belum ada catatan batch per jam pada tanggal ini
          </p>
          <p className="mt-1 text-[12px] text-[#737373]">
            Grafik otomatis terisi saat operator memproses batch label di tanggal terpilih
          </p>
        </div>
      </div>
    );
  }

  const activeInfo =
    hoverHour !== null
      ? hourlyBuckets.find((b) => b.hour === hoverHour) || null
      : null;

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-[12px] text-[#737373]">
        <span>Distribusi resi cocok per jam (berdasarkan riwayat batch)</span>
        <span className="font-['IBM_Plex_Mono',monospace] tabular-nums text-[#525252]">
          {activeInfo
            ? `Pukul ${activeInfo.label}.00: ${activeInfo.count.toLocaleString('id-ID')} resi (${activeInfo.batches} batch)`
            : `Total tercatat: ${totalBatchMatches.toLocaleString('id-ID')} resi · ${batches.length} batch`}
        </span>
      </div>

      <div
        className="relative h-52 rounded-lg border border-[#171717]/8 bg-[#FAFAFA] px-4 pt-6 pb-8 flex items-end gap-1.5"
        onMouseLeave={() => setHoverHour(null)}
      >
        {/* Garis grid horizontal tenang */}
        <div
          className="pointer-events-none absolute inset-x-4 top-6 bottom-8 flex flex-col justify-between"
          aria-hidden="true"
        >
          <div className="border-t border-[#171717]/8" />
          <div className="border-t border-[#171717]/8" />
          <div className="border-t border-[#171717]/8" />
        </div>

        {hourlyBuckets.map((bucket) => {
          const heightPct = bucket.count > 0 ? Math.max(6, Math.round((bucket.count / maxCount) * 100)) : 0;
          const isHighlight = hoverHour === bucket.hour || (hoverHour === null && bucket.hour === peakHour);
          return (
            <div
              key={bucket.hour}
              onMouseEnter={() => setHoverHour(bucket.hour)}
              className="relative z-10 flex-1 h-full flex flex-col justify-end items-center group cursor-default"
            >
              <div className="w-full flex items-end justify-center h-full">
                {bucket.count > 0 ? (
                  <div
                    style={{ height: `${heightPct}%` }}
                    className={`w-full max-w-[24px] rounded-t transition-colors duration-150 ${
                      isHighlight ? 'bg-blue-600' : 'bg-[#171717]/20 group-hover:bg-blue-600'
                    }`}
                  />
                ) : (
                  <div className="w-full max-w-[24px] h-[2px] bg-[#171717]/8" />
                )}
              </div>
              <span className="absolute -bottom-6 font-['IBM_Plex_Mono',monospace] text-[11px] text-[#737373] tabular-nums">
                {bucket.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const DASH_CACHE_PREFIX = 'dash_cache_v2_';

function readDashboardCache(cacheKey: string) {
  try {
    const raw = sessionStorage.getItem(cacheKey);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const Dashboard: React.FC<DashboardProps> = ({ user, connected = true }) => {
  const [selectedDate, setSelectedDate] = useState(() => getTodayDateString());
  const activeTenantId = user?.tenant_id || user?.username;
  const initialCache = activeTenantId
    ? readDashboardCache(`${DASH_CACHE_PREFIX}${activeTenantId}_${getTodayDateString()}`)
    : null;

  const [todayStats, setTodayStats] = useState<DailyStats>(
    initialCache?.todayStats || {
      total_orders: 0,
      total_sent: 0,
      total_pending: 0,
      total_cancel: 0,
      last_updated: '',
    }
  );
  const [recentItems, setRecentItems] = useState<ProcessedItem[]>(initialCache?.recentItems || []);
  const [dayBatches, setDayBatches] = useState<HistoryBatch[]>(initialCache?.dayBatches || []);
  const [loading, setLoading] = useState(!initialCache);
  const [isSyncing, setIsSyncing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [isJedaActive, setIsJedaActive] = useState(false);

  const [detailModal, setDetailModal] = useState<{ type: 'cancel' | 'pending' | null; data: any[] }>({
    type: null,
    data: [],
  });
  const [cancelDetails, setCancelDetails] = useState<any[]>(initialCache?.cancelDetails || []);
  const [pendingDetails, setPendingDetails] = useState<any[]>(initialCache?.pendingDetails || []);

  const isManualDateSelection = useRef(false);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    const checkDateChange = () => {
      const today = getTodayDateString();
      if (!isManualDateSelection.current && selectedDate !== today) {
        setSelectedDate(today);
      }
    };
    const interval = setInterval(checkDateChange, 30000);
    checkDateChange();
    return () => clearInterval(interval);
  }, [selectedDate]);

  const handleDateChange = (newDate: string) => {
    const today = getTodayDateString();
    isManualDateSelection.current = newDate !== today;
    setSelectedDate(newDate);
  };

  const fetchDashboardData = async () => {
    const seq = ++fetchSeqRef.current;
    const dateToUse = selectedDate;
    const tenantId = user?.tenant_id || user?.username;
    const cacheKey = tenantId ? `${DASH_CACHE_PREFIX}${tenantId}_${dateToUse}` : '';
    const cached = cacheKey ? readDashboardCache(cacheKey) : null;

    if (cached) {
      setTodayStats(cached.todayStats);
      setDayBatches(cached.dayBatches || []);
      setRecentItems(cached.recentItems || []);
      setCancelDetails(cached.cancelDetails || []);
      setPendingDetails(cached.pendingDetails || []);
      setLoading(false);
      setIsSyncing(true);
    } else {
      setLoading(true);
      setIsSyncing(true);
    }

    try {
      // 1. Jalankan query history terbaru (limit 120) paralel bersama scan cancel & pending
      const [historyRes, cancelRes, pendingRes] = await Promise.all([
        tenantId
          ? supabase
              .from('label_process_history')
              .select('id, excel_filename, pdf_filenames, matched_count, created_at, username')
              .eq('tenant_id', tenantId)
              .order('created_at', { ascending: false })
              .limit(120)
          : Promise.resolve({ data: [] as any[] }),
        tenantId
          ? supabase
              .from('scanned_items')
              .select('barcode, scan_date')
              .eq('description', '[CANCEL] Camera Scan')
              .eq('scan_date', dateToUse)
              .eq('tenant_id', tenantId)
              .limit(1000)
          : Promise.resolve({ data: [] as any[] }),
        tenantId
          ? supabase
              .from('scanned_items')
              .select('barcode, scan_date')
              .eq('description', '[PENDING] Camera Scan')
              .eq('scan_date', dateToUse)
              .eq('tenant_id', tenantId)
              .limit(1000)
          : Promise.resolve({ data: [] as any[] }),
      ]);

      if (seq !== fetchSeqRef.current) return;

      const tenantHistory = historyRes?.data || [];
      const batchesForDay: HistoryBatch[] = tenantHistory.filter(
        (h: any) => h.created_at && toLocalDateStr(h.created_at) === dateToUse
      );
      setDayBatches(batchesForDay);

      const todayFilenames = batchesForDay.map((b) => b.excel_filename).filter(Boolean);
      const recentFilenames = tenantHistory.slice(0, 60).map((h: any) => h.excel_filename).filter(Boolean);
      const validFilenames = Array.from(new Set([...todayFilenames, ...recentFilenames])).slice(0, 100);

      let uniqueCancelData: any[] = [];
      if (cancelRes?.data) {
        const seen = new Set<string>();
        uniqueCancelData = cancelRes.data.filter((item: any) => {
          if (seen.has(item.barcode)) return false;
          seen.add(item.barcode);
          return true;
        });
      }
      setCancelDetails(uniqueCancelData);

      let uniquePendingData: any[] = [];
      if (pendingRes?.data) {
        const seen = new Set<string>();
        uniquePendingData = pendingRes.data.filter((item: any) => {
          if (seen.has(item.barcode)) return false;
          seen.add(item.barcode);
          return true;
        });
      }
      setPendingDetails(uniquePendingData);

      // 2. Hitung processed_items & ambil 50 order terbaru dalam 1 langkah paralel (chunk 50)
      let orderCount = 0;
      let recents: any[] = [];

      if (validFilenames.length > 0) {
        const CHUNK_SIZE = 50;
        const chunks: string[][] = [];
        for (let i = 0; i < validFilenames.length; i += CHUNK_SIZE) {
          chunks.push(validFilenames.slice(i, i + CHUNK_SIZE));
        }

        const [countResults, recentRes] = await Promise.all([
          Promise.all(
            chunks.map((chunk) =>
              supabase
                .from('processed_items')
                .select('id', { count: 'exact', head: true })
                .eq('date_processed', dateToUse)
                .in('excel_filename', chunk)
            )
          ),
          supabase
            .from('processed_items')
            .select('id, order_id, awb, processed_at, excel_filename')
            .in('excel_filename', chunks[0])
            .order('processed_at', { ascending: false })
            .limit(50),
        ]);

        if (seq !== fetchSeqRef.current) return;

        for (const res of countResults) {
          orderCount += res.count || 0;
        }
        if (recentRes?.data) {
          recents = recentRes.data;
        }
      }

      const cancelCount = uniqueCancelData.length;
      const pendingCount = uniquePendingData.length;
      const total = orderCount || 0;
      const sent = Math.max(0, total - cancelCount - pendingCount);

      const dateNow = new Date();
      const timeStr = `${String(dateNow.getHours()).padStart(2, '0')}.${String(
        dateNow.getMinutes()
      ).padStart(2, '0')}.${String(dateNow.getSeconds()).padStart(2, '0')}`;

      const nextStats: DailyStats = {
        total_orders: total,
        total_sent: sent,
        total_pending: pendingCount,
        total_cancel: cancelCount,
        last_updated: timeStr,
      };

      setTodayStats(nextStats);
      setRecentItems(recents);

      if (cacheKey) {
        try {
          sessionStorage.setItem(
            cacheKey,
            JSON.stringify({
              todayStats: nextStats,
              dayBatches: batchesForDay,
              recentItems: recents,
              cancelDetails: uniqueCancelData,
              pendingDetails: uniquePendingData,
            })
          );
        } catch {
          // Abaikan bila kuota sessionStorage penuh
        }
      }
    } catch (error) {
      console.error('Error fetching dashboard:', error);
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setIsSyncing(false);
      }
    }
  };

  useEffect(() => {
    fetchDashboardData();
  }, [selectedDate, user?.username, user?.tenant_id]);

  const total = todayStats.total_orders || 0;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);

  const todayFormatted = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(selectedDate + 'T00:00:00'));

  const timeFormatted = todayStats.last_updated || '00.00.00';

  const statValues: Record<string, number> = {
    processed: todayStats.total_orders,
    shipped: todayStats.total_sent,
    pending: todayStats.total_pending,
    cancelled: todayStats.total_cancel,
  };

  const filteredItems = recentItems.filter(
    (item) =>
      (item.order_id?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
      (item.awb?.toLowerCase() || '').includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6 font-['Plus_Jakarta_Sans',system-ui,sans-serif] text-[#171717] pb-16">
      {/* Banner mode jeda jika aktif */}
      {isJedaActive && (
        <div className="rounded-xl border border-[#D97706]/30 bg-[#FFFBEB] px-5 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-lg bg-[#FEF3C7] text-[#B45309] grid place-items-center shrink-0">
              <Coffee size={18} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <p className="text-[14px] font-semibold text-[#171717]">Mode jeda operator aktif</p>
              <p className="text-[13px] text-[#525252]">
                Istirahat shift gudang sedang berlangsung
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsJedaActive(false)}
            className="h-9 px-4 rounded-lg bg-[#171717] hover:bg-[#2E2E2E] text-white text-[13px] font-medium transition-colors duration-150"
          >
            Lanjutkan kerja
          </button>
        </div>
      )}

      {/* Header halaman + kontrol tanggal & refresh */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-2 border-b border-[#171717]/8">
        <div>
          <span className="font-['IBM_Plex_Mono',monospace] inline-block text-[11px] font-medium px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20 mb-2">
            Ringkasan Harian
          </span>
          <h1 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#171717]">
            Dasbor statistik
          </h1>
          <p className="mt-1 text-[14px] text-[#525252]">
            Ringkasan pemrosesan resi dan status scan harian
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Pemilih tanggal */}
          <label className="relative h-9 px-3 rounded-lg border border-[#171717]/12 bg-white hover:bg-[#FAFAFA] inline-flex items-center gap-2 text-[13px] font-medium text-[#171717] cursor-pointer transition-colors duration-150 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
            <CalendarDays size={16} strokeWidth={1.5} className="text-blue-600" aria-hidden="true" />
            <span>{todayFormatted}</span>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => handleDateChange(e.target.value)}
              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
              title="Pilih tanggal"
            />
          </label>

          {/* Status sinkronisasi tenang */}
          <span className="h-9 px-3 rounded-lg border border-[#171717]/10 bg-white inline-flex items-center gap-2 text-[12px] text-[#525252] font-['IBM_Plex_Mono',monospace] tabular-nums shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
            <span
              className={`w-2 h-2 rounded-full ${
                connected ? 'bg-[#16A34A]' : 'bg-[#D97706]'
              }`}
              aria-hidden="true"
            />
            <span>{loading ? 'Memuat…' : isSyncing ? 'Sinkronisasi…' : `Update ${timeFormatted}`}</span>
          </span>

          <button
            type="button"
            onClick={fetchDashboardData}
            aria-label="Muat ulang data"
            title="Muat ulang data"
            className="w-9 h-9 rounded-lg border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] grid place-items-center text-[#525252] hover:text-[#171717] transition-colors duration-150 shadow-[0_1px_2px_rgba(0,0,0,0.03)] cursor-pointer"
          >
            <RefreshCw
              size={16}
              strokeWidth={1.5}
              className={isSyncing ? 'animate-spin text-blue-600' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* 4 Kartu angka dengan ikon well semantik yang tegas */}
      <section
        aria-label="Ringkasan harian"
        className="grid grid-cols-2 lg:grid-cols-4 gap-4"
      >
        {STAT_CARDS.map(({ key, label, icon: Icon, iconWell, accentText }) => {
          const count = statValues[key] || 0;
          const share = key === 'processed' ? (total ? 100 : 0) : pct(count);
          const isInteractive = key === 'pending' || key === 'cancelled';

          return (
            <article
              key={key}
              onClick={() => {
                if (key === 'pending') setDetailModal({ type: 'pending', data: pendingDetails });
                if (key === 'cancelled') setDetailModal({ type: 'cancel', data: cancelDetails });
              }}
              className={`rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] bg-white p-5 transition-colors duration-150 ${
                isInteractive ? 'cursor-pointer hover:border-[#171717]/30' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`w-9 h-9 rounded-lg border grid place-items-center shrink-0 ${iconWell}`}>
                  <Icon size={17} strokeWidth={1.5} aria-hidden="true" />
                </span>
                {isInteractive ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#737373]">
                    <span>Detail</span>
                    <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
                  </span>
                ) : (
                  <span className={`font-['IBM_Plex_Mono',monospace] text-[12px] font-medium tabular-nums ${accentText}`}>
                    {share}%
                  </span>
                )}
              </div>
              <p className="mt-4 text-[13px] font-medium text-[#525252]">{label}</p>
              <p className="mt-1 font-['IBM_Plex_Mono',monospace] text-[28px] sm:text-[30px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-[#171717]">
                {count.toLocaleString('id-ID')}
              </p>
              <p className="mt-2.5 text-[12px] text-[#737373] font-['IBM_Plex_Mono',monospace] tabular-nums">
                {share}% dari total hari ini
              </p>
            </article>
          );
        })}
      </section>

      {/* Blok Visual Utama (2/3 grafik & progres + 1/3 daftar batch hari ini) */}
      <section className="grid lg:grid-cols-12 gap-5 items-stretch">
        {/* Kiri (2/3): Progres Penyelesaian + Grafik Nyata Per Jam */}
        <div className="lg:col-span-8 rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] bg-white p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <h2 className="text-[16px] font-semibold text-[#171717]">
                  Progres pengiriman &amp; aktivitas jam
                </h2>
                <p className="mt-0.5 text-[13px] text-[#737373]">
                  Proporsi hasil proses terhadap scan pending dan cancel
                </p>
              </div>
              <span className="font-['IBM_Plex_Mono',monospace] text-[14px] font-medium text-[#171717] tabular-nums">
                {pct(todayStats.total_sent)}% terkirim
              </span>
            </div>

            {/* Bar proporsi ramping */}
            <div
              className="mt-5 h-3 rounded-md bg-[#F4F4F5] overflow-hidden flex"
              role="img"
              aria-label={total ? 'Persentase status pengiriman' : 'Belum ada data'}
            >
              {total > 0 && (
                <>
                  {todayStats.total_sent > 0 && (
                    <div
                      className="bg-[#16A34A] h-full"
                      style={{ width: `${pct(todayStats.total_sent)}%` }}
                      title={`Dikirim: ${todayStats.total_sent.toLocaleString('id-ID')}`}
                    />
                  )}
                  {todayStats.total_pending > 0 && (
                    <div
                      className="bg-[#D97706] h-full"
                      style={{ width: `${pct(todayStats.total_pending)}%` }}
                      title={`Pending: ${todayStats.total_pending.toLocaleString('id-ID')}`}
                    />
                  )}
                  {todayStats.total_cancel > 0 && (
                    <div
                      className="bg-[#DC2626] h-full"
                      style={{ width: `${pct(todayStats.total_cancel)}%` }}
                      title={`Cancel: ${todayStats.total_cancel.toLocaleString('id-ID')}`}
                    />
                  )}
                </>
              )}
            </div>

            <ul className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-[#525252]">
              {STATUS_LEGEND.map((s) => (
                <li key={s.key} className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${s.dot}`} aria-hidden="true" />
                  <span>{s.label}</span>
                  <span className="font-['IBM_Plex_Mono',monospace] text-[#171717] tabular-nums">
                    {(statValues[s.key] || 0).toLocaleString('id-ID')}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <HourlyBatchChart batches={dayBatches} />
        </div>

        {/* Kanan (1/3): Daftar Batch Hari Ini */}
        <aside className="lg:col-span-4 rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] bg-white p-6 flex flex-col">
          <div className="flex items-baseline justify-between gap-2 pb-4 border-b border-[#171717]/8">
            <h2 className="text-[16px] font-semibold text-[#171717]">Batch hari ini</h2>
            <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] tabular-nums">
              {dayBatches.length} file
            </span>
          </div>

          {dayBatches.length > 0 ? (
            <ul className="mt-2 divide-y divide-[#171717]/8 overflow-y-auto max-h-72 pr-1">
              {dayBatches.slice(0, 12).map((b, i) => {
                const displayName =
                  Array.isArray(b.pdf_filenames) && b.pdf_filenames.length > 0
                    ? b.pdf_filenames[0]
                    : b.excel_filename;
                const timeText = b.created_at
                  ? new Date(b.created_at).toLocaleTimeString('id-ID', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '--.--';
                return (
                  <li key={b.id || `${displayName}-${i}`} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p
                        className="text-[13px] font-medium text-[#171717] truncate"
                        title={displayName}
                      >
                        {displayName}
                      </p>
                      <p className="mt-0.5 font-['IBM_Plex_Mono',monospace] text-[11px] text-[#737373] tabular-nums">
                        {timeText}
                        {b.username ? ` · ${b.username}` : ''}
                      </p>
                    </div>
                    <span className="font-['IBM_Plex_Mono',monospace] text-[13px] font-medium text-[#171717] tabular-nums shrink-0">
                      {(Number(b.matched_count) || 0).toLocaleString('id-ID')}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex-1 grid place-items-center py-10 text-center">
              <p className="text-[13px] text-[#737373]">
                {loading ? 'Memuat daftar batch' : 'Belum ada batch diproses pada tanggal ini'}
              </p>
            </div>
          )}
        </aside>
      </section>

      {/* Tabel Aktivitas Terakhir (50 Order) */}
      <section className="rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] bg-white overflow-hidden">
        <div className="px-6 py-4 bg-[#FAFAFA] border-b border-[#171717]/8 flex flex-wrap justify-between items-center gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#171717]">
              Aktivitas terakhir (50 order)
            </h2>
            <p className="text-[12px] text-[#737373]">
              Daftar order terbaru yang tercatat di database
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search
              size={16}
              strokeWidth={1.5}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[#737373]"
              aria-hidden="true"
            />
            <input
              type="text"
              placeholder="Cari ID atau AWB"
              className="w-full h-9 pl-9 pr-3 text-[13px] border border-[#171717]/12 rounded-lg bg-white text-[#171717] placeholder:text-[#737373] focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 transition-colors duration-150"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>

        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-[13px] text-left">
            <thead className="text-[12px] text-[#525252] font-medium bg-[#FAFAFA] border-b border-[#171717]/8 sticky top-0">
              <tr>
                <th className="px-6 py-3 font-medium">Waktu</th>
                <th className="px-6 py-3 font-medium">ID Pesanan</th>
                <th className="px-6 py-3 font-medium">AWB</th>
                <th className="px-6 py-3 font-medium">File sumber</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171717]/8">
              {filteredItems.length > 0 ? (
                filteredItems.map((item) => (
                  <tr key={item.id} className="bg-white hover:bg-[#FAFAFA] transition-colors duration-150">
                    <td className="px-6 py-3 whitespace-nowrap text-[#737373] font-['IBM_Plex_Mono',monospace] text-[12px] tabular-nums">
                      {new Date(item.processed_at).toLocaleTimeString('id-ID')}
                    </td>
                    <td className="px-6 py-3 font-medium text-[#171717] font-['IBM_Plex_Mono',monospace] text-[12px] tabular-nums">
                      {item.order_id}
                    </td>
                    <td className="px-6 py-3 text-blue-700 font-['IBM_Plex_Mono',monospace] text-[12px] font-medium tabular-nums">
                      {item.awb || '-'}
                    </td>
                    <td
                      className="px-6 py-3 text-[#525252] truncate max-w-[240px]"
                      title={item.excel_filename}
                    >
                      {item.excel_filename}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="px-6 py-10 text-center text-[#737373] text-[13px]">
                    {loading ? 'Memuat data' : 'Tidak ada data yang cocok'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Modal Detail Pending / Cancel */}
      {detailModal.type && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#171717]/40 backdrop-blur-sm p-4"
          onClick={() => setDetailModal({ type: null, data: [] })}
        >
          <div
            className="bg-white rounded-2xl shadow-[0_16px_40px_rgba(0,0,0,0.14)] border border-[#171717]/10 w-full max-w-lg max-h-[80vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-[#171717]/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    detailModal.type === 'cancel' ? 'bg-[#DC2626]' : 'bg-[#D97706]'
                  }`}
                  aria-hidden="true"
                />
                <h3 className="text-[16px] font-semibold text-[#171717] tabular-nums">
                  Detail {detailModal.type === 'cancel' ? 'Cancel' : 'Pending'} ({detailModal.data.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailModal({ type: null, data: [] })}
                aria-label="Tutup"
                className="w-8 h-8 rounded-lg hover:bg-[#F4F4F5] flex items-center justify-center text-[#737373] hover:text-[#171717] transition-colors duration-150"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {detailModal.data.length === 0 ? (
                <p className="text-center text-[#737373] py-8 text-[13px]">
                  Tidak ada catatan untuk status ini
                </p>
              ) : (
                <ul className="divide-y divide-[#171717]/8 border border-[#171717]/10 rounded-xl overflow-hidden">
                  {detailModal.data.map((item, idx) => (
                    <li
                      key={idx}
                      className="px-4 py-3 bg-white flex items-center justify-between gap-4 text-[13px]"
                    >
                      <span className="font-['IBM_Plex_Mono',monospace] font-medium text-[#171717] break-all tabular-nums">
                        {item.barcode}
                      </span>
                      <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] shrink-0 tabular-nums">
                        {item.scan_date || '-'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="px-6 py-4 border-t border-[#171717]/10 bg-[#FAFAFA]">
              <button
                type="button"
                onClick={() => setDetailModal({ type: null, data: [] })}
                className="w-full h-10 bg-[#171717] hover:bg-[#2E2E2E] text-white rounded-lg font-medium text-[14px] transition-colors duration-150"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Dashboard;
