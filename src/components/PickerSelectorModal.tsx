import React, { useEffect, useMemo, useState } from 'react';
import { X, Users, Sparkles, RefreshCw, Search, AlertCircle, Check, Lock, Unlock } from 'lucide-react';
import {
  ActivePickerItem,
  FetchActivePickersResult,
  LockedShift,
  ShiftKey,
  fetchActivePickersWithScores,
  getLeastAssignedPicker,
  getLockedShift,
  getShiftLabel,
  setLockedShift,
  subscribePickerUpdates,
} from '../services/pickerScheduleService';

interface PickerSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (picker: ActivePickerItem) => void;
  currentPickerName?: string;
  excludeNames?: Set<string>;
  lockedShift?: LockedShift;
  onLockShiftChange?: (shift: LockedShift) => void;
}

export const PickerSelectorModal: React.FC<PickerSelectorModalProps> = ({
  isOpen,
  onClose,
  onSelect,
  currentPickerName,
  excludeNames,
  lockedShift: controlledLockedShift,
  onLockShiftChange,
}) => {
  const [data, setData] = useState<FetchActivePickersResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [internalLockedShift, setInternalLockedShift] = useState<LockedShift>(() => getLockedShift());

  const activeLockedShift =
    controlledLockedShift !== undefined ? controlledLockedShift : internalLockedShift;

  const handleSetLockedShift = (nextShift: LockedShift) => {
    setLockedShift(nextShift);
    setInternalLockedShift(nextShift);
    if (onLockShiftChange) {
      onLockShiftChange(nextShift);
    }
  };

  const loadPickers = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetchActivePickersWithScores();
      setData(res);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setInternalLockedShift(getLockedShift());
    loadPickers(false);
    const unsub = subscribePickerUpdates(() => {
      loadPickers(true);
    });
    return () => unsub();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    const list = data?.pickers ?? [];
    const q = search.trim().toUpperCase();
    if (!q) return list;
    return list.filter((p) => p.staffName.includes(q));
  }, [data, search]);

  const akmalList = useMemo(() => filtered.filter((p) => p.shiftKey === 'akmal'), [filtered]);
  const rianList = useMemo(() => filtered.filter((p) => p.shiftKey === 'rian'), [filtered]);

  const recommended = useMemo(
    () => getLeastAssignedPicker(data?.pickers ?? [], excludeNames, activeLockedShift),
    [data, excludeNames, activeLockedShift]
  );

  if (!isOpen) return null;

  const renderShiftColumn = (
    shiftKey: ShiftKey,
    title: string,
    items: ActivePickerItem[],
    theme: 'blue' | 'amber'
  ) => {
    const isShiftLocked = activeLockedShift === shiftKey;
    const isOtherShiftLocked =
      activeLockedShift !== null && activeLockedShift !== 'all' && activeLockedShift !== shiftKey;

    const headerCls =
      theme === 'blue'
        ? 'bg-blue-600 text-white border-blue-700'
        : 'bg-amber-600 text-white border-amber-700';
    const cardBorder = isShiftLocked
      ? theme === 'blue'
        ? 'border-blue-500 ring-2 ring-blue-500/20'
        : 'border-amber-500 ring-2 ring-amber-500/20'
      : theme === 'blue'
      ? 'border-blue-200 dark:border-white/[0.1]'
      : 'border-amber-200 dark:border-white/[0.1]';
    const selectedBorder =
      theme === 'blue'
        ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-500/15'
        : 'border-amber-500 bg-amber-50/70 dark:bg-amber-500/15';

    return (
      <div
        className={`flex flex-col min-h-0 rounded-xl border ${cardBorder} bg-white dark:bg-[#19191b] overflow-hidden transition-opacity ${
          isOtherShiftLocked ? 'opacity-70 hover:opacity-100' : ''
        }`}
      >
        <div className={`px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0 ${headerCls}`}>
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 opacity-90 shrink-0" />
            <span className="font-semibold text-sm truncate">{title}</span>
            <span className="text-[11px] font-medium bg-white/20 px-2 py-0.5 rounded-full shrink-0 tabular-nums">
              {items.length} masuk
            </span>
          </div>

          <button
            type="button"
            onClick={() => handleSetLockedShift(isShiftLocked ? null : shiftKey)}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer ${
              isShiftLocked
                ? 'bg-white text-neutral-900 shadow-xs'
                : 'bg-white/15 hover:bg-white/25 text-white border border-white/25'
            }`}
            title={isShiftLocked ? 'Shift ini sedang dikunci di PC ini (klik untuk lepas)' : `Kunci ${title} untuk PC ini`}
          >
            {isShiftLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3 opacity-85" />}
            <span>{isShiftLocked ? 'Terkunci (PC Ini)' : 'Kunci Shift Ini'}</span>
          </button>
        </div>

        <div className="p-3 space-y-2 flex-1 min-h-0 overflow-y-auto bg-slate-50/50 dark:bg-[#141415]/60">
          {items.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Tidak ada picker masuk yang cocok
            </div>
          ) : (
            items.map((picker) => {
              const isSelected =
                currentPickerName?.trim().toUpperCase() === picker.staffName;
              const isZero = picker.assignCount === 0;
              return (
                <button
                  key={`${picker.shiftKey}-${picker.staffName}`}
                  type="button"
                  onClick={() => {
                    onSelect(picker);
                    onClose();
                  }}
                  className={`w-full text-left px-3.5 py-2.5 rounded-lg border transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                    isSelected
                      ? selectedBorder
                      : 'border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#232325] hover:border-slate-300 dark:hover:border-white/[0.2] hover:bg-slate-50 dark:hover:bg-[#2b2b2f]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-sm text-slate-800 dark:text-neutral-100 truncate">
                        {picker.staffName}
                      </span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />}
                    </div>
                    {picker.lastClaimedBy && (
                      <p className="text-[11px] text-slate-400 dark:text-neutral-400 truncate mt-0.5">
                        Terakhir: {picker.lastClaimedBy}
                      </p>
                    )}
                  </div>

                  <span
                    className={`flex-shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full tabular-nums ${
                      isZero
                        ? 'bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                        : 'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-white/[0.08] dark:text-neutral-300 dark:border-white/[0.12]'
                    }`}
                  >
                    {isZero ? '0x · Belum' : `${picker.assignCount}x`}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-[95vw] max-w-6xl h-[88vh] max-h-[88vh] bg-white dark:bg-[#19191b] rounded-2xl shadow-2xl border border-slate-200 dark:border-white/[0.1] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/[0.08] flex items-center justify-between gap-3 bg-white dark:bg-[#19191b] shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-neutral-100">
                Pilih Picker Aktif Hari Ini
              </h3>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 px-2 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Realtime
              </span>
              {activeLockedShift && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 px-2.5 py-0.5 rounded-full">
                  <Lock className="w-3 h-3" />
                  Fokus PC Ini: {getShiftLabel(activeLockedShift)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-neutral-400 mt-1">
              {data?.today
                ? `${data.today.dayLabel}, ${data.today.workDate} · ${data.pickers.length} picker masuk (diurutkan dari yang paling sedikit)`
                : 'Memuat jadwal picker dari VPS...'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadPickers(false)}
              disabled={loading}
              className="p-2 text-slate-500 dark:text-neutral-400 hover:text-slate-700 dark:hover:text-neutral-100 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
              title="Refresh data server"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-neutral-100 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Bar Kunci Shift Per PC */}
        <div className="px-6 py-3 bg-[#FAFAFA] dark:bg-[#141415] border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-neutral-400 mr-1">
              Kunci shift otomatis di PC ini:
            </span>
            <button
              type="button"
              onClick={() => handleSetLockedShift('akmal')}
              className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                activeLockedShift === 'akmal'
                  ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                  : 'bg-white dark:bg-[#232325] text-slate-700 dark:text-neutral-200 border-slate-200 dark:border-white/[0.1] hover:border-blue-400'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Shift Akmal ({akmalList.length})</span>
            </button>

            <button
              type="button"
              onClick={() => handleSetLockedShift('rian')}
              className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                activeLockedShift === 'rian'
                  ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                  : 'bg-white dark:bg-[#232325] text-slate-700 dark:text-neutral-200 border-slate-200 dark:border-white/[0.1] hover:border-amber-400'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Shift Rian ({rianList.length})</span>
            </button>

            <button
              type="button"
              onClick={() => handleSetLockedShift('all')}
              className={`h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                activeLockedShift === 'all'
                  ? 'bg-slate-900 dark:bg-neutral-100 text-white dark:text-neutral-900 border-slate-900 dark:border-neutral-100'
                  : 'bg-white dark:bg-[#232325] text-slate-700 dark:text-neutral-200 border-slate-200 dark:border-white/[0.1] hover:border-slate-400'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Semua Shift</span>
            </button>

            {activeLockedShift && (
              <button
                type="button"
                onClick={() => handleSetLockedShift(null)}
                className="h-8 px-2.5 rounded-lg text-xs font-medium text-slate-500 dark:text-neutral-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 inline-flex items-center gap-1 transition-colors cursor-pointer"
                title="Kosongkan fokus shift pada PC ini"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Lepas</span>
              </button>
            )}
          </div>

          <span className="text-[11px] text-slate-500 dark:text-neutral-400">
            Tersimpan khusus di PC ini · Tidak mengubah pilihan shift PC admin lain
          </span>
        </div>

        {/* Toolbar: Search + Auto Pick */}
        <div className="px-6 py-3 bg-slate-50 dark:bg-[#19191b] border-b border-slate-200 dark:border-white/[0.08] flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama picker..."
              className="w-full h-10 pl-9 pr-3 text-sm bg-white dark:bg-[#232325] text-slate-900 dark:text-neutral-100 border border-slate-300 dark:border-white/[0.12] rounded-lg outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <button
            type="button"
            disabled={!recommended}
            onClick={() => {
              if (recommended) {
                if (!activeLockedShift) {
                  handleSetLockedShift(recommended.shiftKey);
                }
                onSelect(recommended);
                onClose();
              }
            }}
            className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-neutral-100 dark:hover:bg-white disabled:bg-slate-300 dark:disabled:bg-neutral-700 text-white dark:text-neutral-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors flex-shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-300 dark:text-amber-600" />
            {recommended
              ? `Pilih Otomatis (${recommended.staffName} · ${recommended.assignCount}x · ${recommended.shiftLabel})`
              : 'Pilih Otomatis (Paling Merata)'}
          </button>
        </div>

        {/* Alerts */}
        {data?.error && (
          <div className="mx-6 mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{data.error}</span>
          </div>
        )}

        {data && !data.error && !data.claimsTableReady && (
          <div className="mx-6 mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>
              Tabel <code>picker_daily_claims</code> belum dibuat di Supabase VPS. Jalankan file{' '}
              <code>create_picker_daily_claims_table.sql</code> di SQL Editor VPS agar sistem nilai
              &amp; kunci anti-bentrok antar PC aktif.
            </span>
          </div>
        )}

        {/* Shift Columns */}
        <div className="p-6 flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 gap-5 overflow-hidden">
          {renderShiftColumn('akmal', 'Shift Akmal', akmalList, 'blue')}
          {renderShiftColumn('rian', 'Shift Rian', rianList, 'amber')}
        </div>
      </div>
    </div>
  );
};
