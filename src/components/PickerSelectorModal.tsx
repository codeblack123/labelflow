import React, { useEffect, useMemo, useState } from 'react';
import { X, Users, Sparkles, RefreshCw, Search, AlertCircle, Check } from 'lucide-react';
import {
  ActivePickerItem,
  FetchActivePickersResult,
  fetchActivePickersWithScores,
  getLeastAssignedPicker,
  subscribePickerUpdates,
} from '../services/pickerScheduleService';

interface PickerSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (picker: ActivePickerItem) => void;
  currentPickerName?: string;
  excludeNames?: Set<string>;
}

export const PickerSelectorModal: React.FC<PickerSelectorModalProps> = ({
  isOpen,
  onClose,
  onSelect,
  currentPickerName,
  excludeNames,
}) => {
  const [data, setData] = useState<FetchActivePickersResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');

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
    () => getLeastAssignedPicker(data?.pickers ?? [], excludeNames),
    [data, excludeNames]
  );

  if (!isOpen) return null;

  const renderShiftColumn = (
    title: string,
    items: ActivePickerItem[],
    theme: 'blue' | 'amber'
  ) => {
    const headerCls =
      theme === 'blue'
        ? 'bg-blue-600 text-white border-blue-700'
        : 'bg-amber-600 text-white border-amber-700';
    const cardBorder = theme === 'blue' ? 'border-blue-200' : 'border-amber-200';
    const selectedBorder =
      theme === 'blue'
        ? 'border-blue-500 bg-blue-50/70'
        : 'border-amber-500 bg-amber-50/70';

    return (
      <div className={`flex flex-col rounded-xl border ${cardBorder} bg-white overflow-hidden`}>
        <div className={`px-4 py-2.5 border-b flex items-center justify-between ${headerCls}`}>
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 opacity-90" />
            <span className="font-semibold text-sm">{title}</span>
          </div>
          <span className="text-xs font-medium bg-white/20 px-2 py-0.5 rounded-full">
            {items.length} masuk
          </span>
        </div>

        <div className="p-2.5 space-y-1.5 max-h-[340px] overflow-y-auto bg-slate-50/50">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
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
                  className={`w-full text-left px-3 py-2.5 rounded-lg border transition-all flex items-center justify-between gap-2 ${
                    isSelected
                      ? selectedBorder
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-sm text-slate-800 truncate">
                        {picker.staffName}
                      </span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />}
                    </div>
                    {picker.lastClaimedBy && (
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        Terakhir: {picker.lastClaimedBy}
                      </p>
                    )}
                  </div>

                  <span
                    className={`flex-shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full ${
                      isZero
                        ? 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-600 border border-slate-200'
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-white">
          <div>
            <div className="flex items-center gap-2.5">
              <h3 className="text-base font-bold text-slate-900">
                Pilih Picker Aktif Hari Ini
              </h3>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Realtime
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {data?.today
                ? `${data.today.dayLabel}, ${data.today.workDate} · ${data.pickers.length} picker masuk (diurutkan dari yang paling sedikit)`
                : 'Memuat jadwal picker dari VPS...'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadPickers(false)}
              disabled={loading}
              className="p-2 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
              title="Refresh data server"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Toolbar: Search + Auto Pick */}
        <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama picker..."
              className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-lg outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <button
            type="button"
            disabled={!recommended}
            onClick={() => {
              if (recommended) {
                onSelect(recommended);
                onClose();
              }
            }}
            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors flex-shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            {recommended
              ? `Pilih Otomatis (${recommended.staffName} · ${recommended.assignCount}x)`
              : 'Pilih Otomatis (Paling Merata)'}
          </button>
        </div>

        {/* Alerts */}
        {data?.error && (
          <div className="mx-5 mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{data.error}</span>
          </div>
        )}

        {data && !data.error && !data.claimsTableReady && (
          <div className="mx-5 mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>
              Tabel <code>picker_daily_claims</code> belum dibuat di Supabase VPS. Jalankan file{' '}
              <code>create_picker_daily_claims_table.sql</code> di SQL Editor VPS agar sistem nilai
              & kunci anti-bentrok antar PC aktif.
            </span>
          </div>
        )}

        {/* Shift Columns */}
        <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4">
          {renderShiftColumn('Shift Akmal', akmalList, 'blue')}
          {renderShiftColumn('Shift Rian', rianList, 'amber')}
        </div>
      </div>
    </div>
  );
};
