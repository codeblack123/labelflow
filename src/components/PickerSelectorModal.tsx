import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Search,
  RefreshCw,
  AlertCircle,
  Check,
  Lock,
  Unlock,
  UserX,
  RotateCcw,
  UserCheck,
  HelpCircle,
  Clock,
  ChevronDown,
  FileText,
  UserPlus,
} from 'lucide-react';
import {
  ActivePickerItem,
  FetchActivePickersResult,
  LockedShift,
  ShiftKey,
  addExtraPickerForToday,
  clearExcludedPickers,
  fetchActivePickersWithScores,
  getExcludedPickers,
  getLeastAssignedPicker,
  getLockedShift,
  getShiftLabel,
  resetShiftClaimCounts,
  setLockedShift,
  subscribePickerUpdates,
  toggleExcludedPicker,
} from '../services/pickerScheduleService';
import {
  BackfillProgress,
  PickerClaimLogEntry,
  backfillPickerLogsFromR2History,
  buildBatchSignature,
  fetchPickerClaimLogsForDate,
} from '../services/pickerClaimLogService';

interface PickerSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (picker: ActivePickerItem) => void;
  currentPickerName?: string;
  excludeNames?: Set<string>;
  lockedShift?: LockedShift;
  onLockShiftChange?: (shift: LockedShift) => void;
  userLabel?: string | null;
  user?: { username?: string; assigned_warehouses?: string[] } | null;
}

const TUTORIAL_SEEN_KEY = 'labelflow_picker_modal_tutorial_v1';
const TUTORIAL_DURATION_SEC = 7;

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface CalloutGeometry {
  lines: Array<{
    id: string;
    num: string;
    sx: number;
    sy: number;
    dx: number;
    dy: number;
    points: string;
    targetBox: RectBox;
  }>;
  modalW: number;
  modalH: number;
}

export const PickerSelectorModal: React.FC<PickerSelectorModalProps> = ({
  isOpen,
  onClose,
  onSelect,
  currentPickerName,
  excludeNames,
  lockedShift: controlledLockedShift,
  onLockShiftChange,
  userLabel,
  user,
}) => {
  const [data, setData] = useState<FetchActivePickersResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [internalLockedShift, setInternalLockedShift] = useState<LockedShift>(() => getLockedShift());
  const [persistedExcluded, setPersistedExcluded] = useState<Set<string>>(() => getExcludedPickers());
  const [showTutorial, setShowTutorial] = useState(false);
  const [tutorialCountdown, setTutorialCountdown] = useState(TUTORIAL_DURATION_SEC);
  const [calloutGeo, setCalloutGeo] = useState<CalloutGeometry | null>(null);
  const [devModeNew, setDevModeNew] = useState(false);
  const [resettingShift, setResettingShift] = useState<ShiftKey | 'all' | null>(null);
  const [claimLogs, setClaimLogs] = useState<PickerClaimLogEntry[]>([]);
  const [expandedPickerKey, setExpandedPickerKey] = useState<string | null>(null);
  const [backfillingKey, setBackfillingKey] = useState<string | null>(null);
  const [backfillProgress, setBackfillProgress] = useState<BackfillProgress | null>(null);
  const autoBackfilledKeysRef = useRef<Set<string>>(new Set());
  const [showAddPickerForm, setShowAddPickerForm] = useState(false);
  const [newPickerName, setNewPickerName] = useState('');
  const [newPickerShift, setNewPickerShift] = useState<ShiftKey>('akmal');
  const [addingPicker, setAddingPicker] = useState(false);
  const [addPickerError, setAddPickerError] = useState<string | null>(null);

  const claimLogsMap = useMemo(() => {
    const map = new Map<string, PickerClaimLogEntry[]>();
    const seenSigByPicker = new Map<string, Set<string>>();
    for (const entry of claimLogs) {
      const k = `${entry.shiftKey}-${entry.staffName}`;
      const sig = buildBatchSignature(entry.excelFilename, entry.pdfFilenames);
      if (sig) {
        let seen = seenSigByPicker.get(k);
        if (!seen) {
          seen = new Set<string>();
          seenSigByPicker.set(k, seen);
        }
        if (seen.has(sig)) continue;
        seen.add(sig);
      }
      const arr = map.get(k) || [];
      arr.push(entry);
      map.set(k, arr);
    }
    return map;
  }, [claimLogs]);

  const secretBufferRef = useRef('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const modalBoxRef = useRef<HTMLDivElement | null>(null);
  const tutorialOverlayRef = useRef<HTMLDivElement | null>(null);
  const shiftTargetRef = useRef<HTMLDivElement | null>(null);
  const searchTargetRef = useRef<HTMLDivElement | null>(null);
  const addPickerTargetRef = useRef<HTMLButtonElement | null>(null);
  const autoPickTargetRef = useRef<HTMLButtonElement | null>(null);
  const excludeTargetRef = useRef<HTMLButtonElement | null>(null);
  const columnsFallbackRef = useRef<HTMLDivElement | null>(null);
  const card1Ref = useRef<HTMLDivElement | null>(null);
  const card2Ref = useRef<HTMLDivElement | null>(null);
  const card3Ref = useRef<HTMLDivElement | null>(null);
  const card4Ref = useRef<HTMLDivElement | null>(null);
  const card5Ref = useRef<HTMLDivElement | null>(null);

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
      const [res, logs] = await Promise.all([
        fetchActivePickersWithScores(),
        fetchPickerClaimLogsForDate(),
      ]);
      setData(res);
      setPersistedExcluded(new Set(res.excludedNames));
      setClaimLogs(logs);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setSearch('');
      setShowTutorial(false);
      setExpandedPickerKey(null);
      autoBackfilledKeysRef.current.clear();
      setShowAddPickerForm(false);
      setNewPickerName('');
      setAddPickerError(null);
      return;
    }
    setSearch('');
    setInternalLockedShift(getLockedShift());
    setPersistedExcluded(getExcludedPickers());
    loadPickers(false);

    try {
      const seen = localStorage.getItem(TUTORIAL_SEEN_KEY);
      if (!seen) {
        setShowTutorial(true);
        setTutorialCountdown(TUTORIAL_DURATION_SEC);
      }
    } catch {
      // Ignore storage errors
    }

    const unsub = subscribePickerUpdates(() => {
      loadPickers(true);
    });
    const onExcludedEvent = () => {
      setPersistedExcluded(getExcludedPickers());
    };
    const onWindowFocus = () => {
      loadPickers(true);
    };
    const pollInterval = window.setInterval(() => {
      setInternalLockedShift(getLockedShift());
      loadPickers(true);
    }, 10000);
    window.addEventListener('excludedpickerschange', onExcludedEvent);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      unsub();
      window.clearInterval(pollInterval);
      window.removeEventListener('excludedpickerschange', onExcludedEvent);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !showTutorial) return;
    if (tutorialCountdown <= 0) return;
    const timer = window.setTimeout(() => {
      setTutorialCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [isOpen, showTutorial, tutorialCountdown]);

  const measureTutorialGeometry = useCallback(() => {
    const overlayEl = tutorialOverlayRef.current;
    const modalEl = modalBoxRef.current;
    if (!overlayEl || !modalEl || !isOpen || !showTutorial) return;
    const oRect = overlayEl.getBoundingClientRect();
    const mRect = modalEl.getBoundingClientRect();
    const toLocal = (el: HTMLElement | null): RectBox | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return {
        left: r.left - oRect.left,
        top: r.top - oRect.top,
        width: r.width,
        height: r.height,
      };
    };

    const sShift = toLocal(shiftTargetRef.current);
    const d1 = toLocal(card1Ref.current);
    const sSearch = toLocal(searchTargetRef.current);
    const d2 = toLocal(card2Ref.current);
    const sAdd = toLocal(addPickerTargetRef.current);
    const d3 = toLocal(card3Ref.current);
    const sExclude = toLocal(excludeTargetRef.current || columnsFallbackRef.current);
    const d4 = toLocal(card4Ref.current);
    const sAuto = toLocal(autoPickTargetRef.current);
    const d5 = toLocal(card5Ref.current);

    const lines: CalloutGeometry['lines'] = [];
    const modalLeft = mRect.left - oRect.left;
    const modalRight = mRect.right - oRect.left;

    if (sShift && d1) {
      const sx = sShift.left - 4;
      const sy = sShift.top + sShift.height * 0.5;
      const dx = d1.left + d1.width * 0.5;
      const dy = d1.top;
      const gutterX = Math.max(14, modalLeft - 14);
      const midY = dy - 26;
      lines.push({
        id: 'shift',
        num: '01',
        sx,
        sy,
        dx,
        dy,
        points: `${sx},${sy} ${gutterX},${sy} ${gutterX},${midY} ${dx},${midY} ${dx},${dy}`,
        targetBox: sShift,
      });
    }

    if (sSearch && d2) {
      const sx = sSearch.left + sSearch.width * 0.35;
      const sy = sSearch.top + sSearch.height + 4;
      const dx = d2.left + d2.width * 0.5;
      const dy = d2.top;
      const midY = Math.max(sy + 14, dy - 22);
      lines.push({
        id: 'search',
        num: '02',
        sx,
        sy,
        dx,
        dy,
        points: `${sx},${sy} ${sx},${midY} ${dx},${midY} ${dx},${dy}`,
        targetBox: sSearch,
      });
    }

    if (sAdd && d3) {
      const sx = sAdd.left + sAdd.width * 0.5;
      const sy = sAdd.top - 4;
      const dx = d3.left + d3.width * 0.5;
      const dy = d3.top;
      const topGutterY = Math.max(12, sAdd.top - 22);
      const rightGutterX = Math.min(oRect.width - 14, modalRight + 16);
      const midY = dy - 34;
      lines.push({
        id: 'addpicker',
        num: '03',
        sx,
        sy,
        dx,
        dy,
        points: `${sx},${sy} ${sx},${topGutterY} ${rightGutterX},${topGutterY} ${rightGutterX},${midY} ${dx},${midY} ${dx},${dy}`,
        targetBox: sAdd,
      });
    }

    if (sExclude && d4) {
      const sx = sExclude.left + sExclude.width * 0.5;
      const sy = sExclude.top + sExclude.height + 4;
      const dx = d4.left + d4.width * 0.5;
      const dy = d4.top;
      const midY = Math.max(sy + 14, dy - 16);
      lines.push({
        id: 'exclude',
        num: '04',
        sx,
        sy,
        dx,
        dy,
        points: `${sx},${sy} ${sx},${midY} ${dx},${midY} ${dx},${dy}`,
        targetBox: sExclude,
      });
    }

    if (sAuto && d5) {
      const sx = sAuto.left + sAuto.width + 4;
      const sy = sAuto.top + sAuto.height * 0.5;
      const dx = d5.left + d5.width * 0.5;
      const dy = d5.top;
      const rightGutterX = Math.min(oRect.width - 24, modalRight + 6);
      const midY = dy - 26;
      lines.push({
        id: 'autopick',
        num: '05',
        sx,
        sy,
        dx,
        dy,
        points: `${sx},${sy} ${rightGutterX},${sy} ${rightGutterX},${midY} ${dx},${midY} ${dx},${dy}`,
        targetBox: sAuto,
      });
    }

    setCalloutGeo({
      lines,
      modalW: oRect.width,
      modalH: oRect.height,
    });
  }, [isOpen, showTutorial]);

  useLayoutEffect(() => {
    if (!isOpen || !showTutorial) return;
    const raf = requestAnimationFrame(measureTutorialGeometry);
    window.addEventListener('resize', measureTutorialGeometry);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', measureTutorialGeometry);
    };
  }, [isOpen, showTutorial, data, measureTutorialGeometry]);

  const openTutorialLayer = () => {
    let seen = false;
    try {
      seen = Boolean(localStorage.getItem(TUTORIAL_SEEN_KEY));
    } catch {
      seen = false;
    }
    setTutorialCountdown(seen ? 0 : TUTORIAL_DURATION_SEC);
    setShowTutorial(true);
  };

  const closeTutorialLayer = () => {
    if (tutorialCountdown > 0) return;
    try {
      localStorage.setItem(TUTORIAL_SEEN_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    setShowTutorial(false);
  };

  useEffect(() => {
    if (!isOpen) return;
    secretBufferRef.current = '';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showTutorial) {
          if (tutorialCountdown <= 0) closeTutorialLayer();
          return;
        }
        onClose();
        return;
      }

      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.length === 1 &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        const next = (secretBufferRef.current + e.key.toLowerCase()).slice(-7);
        secretBufferRef.current = next;
        if (next === 'devmenu') {
          setDevModeNew((prev) => !prev);
          secretBufferRef.current = '';
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, showTutorial, tutorialCountdown]);

  const combinedExcluded = useMemo(() => {
    const merged = new Set<string>(persistedExcluded);
    if (excludeNames) {
      excludeNames.forEach((n) => merged.add(n.trim().toUpperCase()));
    }
    return merged;
  }, [persistedExcluded, excludeNames]);

  const filtered = useMemo(() => {
    const list = data?.pickers ?? [];
    const q = search.trim().toUpperCase();
    if (!q) return list;
    return list.filter((p) => p.staffName.includes(q));
  }, [data, search]);

  const akmalAll = useMemo(
    () => (data?.pickers ?? []).filter((p) => p.shiftKey === 'akmal'),
    [data]
  );
  const rianAll = useMemo(
    () => (data?.pickers ?? []).filter((p) => p.shiftKey === 'rian'),
    [data]
  );

  const akmalFiltered = useMemo(
    () => filtered.filter((p) => p.shiftKey === 'akmal'),
    [filtered]
  );
  const rianFiltered = useMemo(
    () => filtered.filter((p) => p.shiftKey === 'rian'),
    [filtered]
  );

  const recommended = useMemo(
    () => getLeastAssignedPicker(data?.pickers ?? [], combinedExcluded, activeLockedShift),
    [data, combinedExcluded, activeLockedShift]
  );

  const handleToggleExclude = async (picker: ActivePickerItem) => {
    const res = await toggleExcludedPicker(
      picker.staffName,
      picker.shiftKey,
      userLabel,
      data?.today.workDate
    );
    setPersistedExcluded(new Set(res.all));
    await loadPickers(true);
  };

  const handleRestoreAllExcluded = async () => {
    await clearExcludedPickers(data?.today.workDate);
    setPersistedExcluded(new Set());
    await loadPickers(true);
  };

  const handleBackfillFromR2 = async (picker: ActivePickerItem, rowKey: string) => {
    if (backfillingKey) return;
    setBackfillingKey(rowKey);
    setBackfillProgress({ scanned: 0, total: 0, foundForTarget: 0, foundTotal: 0 });
    try {
      const res = await backfillPickerLogsFromR2History({
        workDate: data?.workDate,
        knownPickers: data?.pickers || [],
        targetStaffName: picker.staffName,
        targetExpectedCount: picker.assignCount,
        targetLastClaimedAt: picker.lastClaimedAt,
        user,
        onProgress: (p) => setBackfillProgress(p),
      });
      setClaimLogs(res.logs);
    } finally {
      setBackfillingKey(null);
      setBackfillProgress(null);
    }
  };

  const handleAddExtraPicker = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPickerName.trim().toUpperCase();
    if (!clean) {
      setAddPickerError('Nama picker wajib diisi');
      return;
    }
    setAddingPicker(true);
    setAddPickerError(null);
    try {
      const res = await addExtraPickerForToday(newPickerShift, clean, userLabel);
      if (!res.ok) {
        setAddPickerError(res.error || 'Gagal menambah picker');
        return;
      }
      setNewPickerName('');
      setShowAddPickerForm(false);
      await loadPickers(true);
    } finally {
      setAddingPicker(false);
    }
  };

  const handleResetShiftClaims = async (targetShift: ShiftKey | 'all', staffName?: string) => {
    if (resettingShift) return;
    setResettingShift(targetShift);
    try {
      const res = await resetShiftClaimCounts(targetShift, data?.today.workDate, staffName);
      if (res.ok) {
        await loadPickers(true);
        window.dispatchEvent(new CustomEvent('excludedpickerschange'));
      }
    } finally {
      setResettingShift(null);
    }
  };

  if (!isOpen) return null;

  const totalExcludedToday = persistedExcluded.size;

  const renderShiftColumn = (
    shiftKey: ShiftKey,
    title: string,
    filteredItems: ActivePickerItem[],
    allShiftItems: ActivePickerItem[]
  ) => {
    const isShiftLocked = activeLockedShift === shiftKey;
    const isDimmedByOtherLock =
      activeLockedShift !== null && activeLockedShift !== 'all' && activeLockedShift !== shiftKey;

    const activeItems = filteredItems.filter((p) => !combinedExcluded.has(p.staffName));
    const excludedItems = filteredItems.filter((p) => combinedExcluded.has(p.staffName));
    const eligibleTotalCount = allShiftItems.filter((p) => !combinedExcluded.has(p.staffName)).length;

    return (
      <section
        aria-label={title}
        className={`flex flex-col min-h-0 rounded-xl border bg-white dark:bg-[#19191b] overflow-hidden transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isShiftLocked
            ? 'border-[#171717]/30 dark:border-white/30'
            : 'border-[#171717]/10 dark:border-white/[0.08]'
        } ${isDimmedByOtherLock ? 'opacity-65 hover:opacity-100' : ''}`}
      >
        {/* Header kolom shift (permukaan netral tenang) */}
        <div className="px-4 py-3 border-b border-[#171717]/8 dark:border-white/[0.08] bg-[#fafafa] dark:bg-[#141415] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full shrink-0 ${
                shiftKey === 'akmal' ? 'bg-orange-600 dark:bg-orange-400' : 'bg-amber-500 dark:bg-amber-400'
              }`}
            />
            <h4 className="font-medium text-sm text-[#171717] dark:text-[#ededed] truncate">
              {title}
            </h4>
            <span className="text-xs text-[#737373] dark:text-[#85858b] tabular-nums shrink-0">
              {eligibleTotalCount} aktif
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {devModeNew && (
              <button
                type="button"
                disabled={resettingShift !== null}
                onClick={() => void handleResetShiftClaims(shiftKey)}
                title={`Reset skor ${title} (1x, 2x, ...) menjadi 0x`}
                className="h-8 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 border border-[#dc2626]/30 bg-[#fef2f2] text-[#dc2626] hover:bg-[#fee2e2] transition-colors duration-150 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${resettingShift === shiftKey ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                <span>{resettingShift === shiftKey ? 'Mereset…' : 'Reset 0x'}</span>
              </button>
            )}
            {!activeLockedShift && (
              <span className="text-[11px] font-medium text-[#dc2626] dark:text-[#f87171] animate-pulse whitespace-nowrap select-none">
                Pilih salah satu shift, klik →
              </span>
            )}
            <button
              type="button"
              onClick={() => handleSetLockedShift(isShiftLocked ? null : shiftKey)}
            className={`h-8 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 border transition-colors duration-150 shrink-0 cursor-pointer ${
              isShiftLocked
                ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415] border-[#171717] dark:border-[#ededed]'
                : 'bg-white dark:bg-[#232325] text-[#525252] dark:text-[#a1a1a6] border-[#171717]/12 dark:border-white/[0.1] hover:text-[#171717] dark:hover:text-[#ededed] hover:border-[#171717]/25 dark:hover:border-white/20'
            }`}
            title={
              isShiftLocked
                ? 'Shift ini dikunci pada PC ini (klik untuk lepas)'
                : `Kunci ${title} pada PC ini`
            }
          >
            {isShiftLocked ? (
              <Lock className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <Unlock className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
            <span>{isShiftLocked ? 'Terkunci' : 'Kunci shift'}</span>
          </button>
          </div>
        </div>

        {/* Daftar picker gaya manifest gudang */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-white dark:bg-[#19191b]">
          {activeItems.length === 0 && excludedItems.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-[#737373] dark:text-[#85858b]">
              Tidak ada nama picker yang cocok
            </div>
          ) : (
            <>
              {activeItems.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-[#737373] dark:text-[#85858b]">
                  Semua picker pada daftar ini sedang dikecualikan
                </div>
              ) : (
                <div className="divide-y divide-[#171717]/[0.06] dark:divide-white/[0.06]">
                  {activeItems.map((picker, idx) => {
                    const isSelected =
                      currentPickerName?.trim().toUpperCase() === picker.staffName;
                    const isRecommended =
                      recommended?.shiftKey === picker.shiftKey &&
                      recommended?.staffName === picker.staffName;
                    const isZero = picker.assignCount === 0;
                    const attachExcludeTutorialRef = shiftKey === 'akmal' && idx === 0;
                    const rowKey = `${picker.shiftKey}-${picker.staffName}`;
                    const isExpanded = !isZero && expandedPickerKey === rowKey;
                    const pickerLogs = isZero ? [] : (claimLogsMap.get(rowKey) || []);

                    return (
                      <div
                        key={rowKey}
                        className={`transition-colors duration-150 ${
                          isSelected
                            ? 'bg-[#f4f4f5] dark:bg-white/[0.06] border-l-2 border-l-[#171717] dark:border-l-[#ededed]'
                            : 'hover:bg-[#fafafa] dark:hover:bg-white/[0.03]'
                        }`}
                      >
                        <div className="min-h-[48px] px-4 py-2 flex items-center justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              onSelect(picker);
                              onClose();
                            }}
                            className="flex-1 min-w-0 text-left cursor-pointer py-0.5"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium text-[#171717] dark:text-[#ededed] truncate">
                                {picker.staffName}
                              </span>
                              {isSelected && (
                                <Check
                                  className="w-4 h-4 text-[#16a34a] dark:text-[#4cc38a] shrink-0"
                                  strokeWidth={1.75}
                                />
                              )}
                              {picker.isExtra && (
                                <span className="text-[10px] font-medium text-[#1d4ed8] dark:text-[#60a5fa] bg-[#eff6ff] dark:bg-[#1d4ed8]/15 px-1.5 py-0.5 rounded shrink-0">
                                  Tambahan
                                </span>
                              )}
                              {isRecommended && !isSelected && (
                                <span className="text-[11px] font-medium text-[#525252] dark:text-[#a1a1a6] bg-[#f4f4f5] dark:bg-white/[0.08] px-1.5 py-0.5 rounded shrink-0">
                                  Berikutnya
                                </span>
                              )}
                            </div>
                            {picker.lastClaimedBy && (
                              <p className="text-xs text-[#737373] dark:text-[#85858b] truncate mt-0.5">
                                Terakhir: {picker.lastClaimedBy}
                              </p>
                            )}
                          </button>

                          <div className="flex items-center gap-2 shrink-0">
                            {isZero ? (
                              <span className="text-xs font-medium px-2 py-1 rounded-md border tabular-nums min-w-[64px] text-center bg-[#f0fdf4] text-[#15803d] border-[#bbf7d0] dark:bg-[#4cc38a]/10 dark:text-[#4cc38a] dark:border-[#4cc38a]/25">
                                0x · Siap
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextOpen = !isExpanded;
                                  setExpandedPickerKey(nextOpen ? rowKey : null);
                                  if (
                                    nextOpen &&
                                    pickerLogs.length < picker.assignCount &&
                                    !autoBackfilledKeysRef.current.has(rowKey) &&
                                    !backfillingKey
                                  ) {
                                    autoBackfilledKeysRef.current.add(rowKey);
                                    void handleBackfillFromR2(picker, rowKey);
                                  }
                                }}
                                title="Klik untuk melihat detail batch/custom resi hari ini"
                                className={`text-xs font-medium px-2 py-1 rounded-md border tabular-nums min-w-[64px] inline-flex items-center justify-center gap-1 transition-colors duration-150 cursor-pointer ${
                                  isExpanded
                                    ? 'bg-[#171717] text-white border-[#171717] dark:bg-[#ededed] dark:text-[#141415] dark:border-[#ededed]'
                                    : 'bg-[#fafafa] text-[#525252] border-[#171717]/15 hover:border-[#171717]/35 hover:text-[#171717] dark:bg-[#232325] dark:text-[#a1a1a6] dark:border-white/[0.12] dark:hover:text-[#ededed]'
                                }`}
                              >
                                <span>{picker.assignCount}x</span>
                                <ChevronDown
                                  className={`w-3 h-3 transition-transform duration-150 ${
                                    isExpanded ? 'rotate-180' : ''
                                  }`}
                                  strokeWidth={1.75}
                                />
                              </button>
                            )}

                            {devModeNew && !isZero && (
                              <button
                                type="button"
                                disabled={resettingShift !== null}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleResetShiftClaims(picker.shiftKey, picker.staffName);
                                }}
                                title={`Reset skor ${picker.staffName} menjadi 0x`}
                                className="h-8 px-2 rounded-md border border-[#dc2626]/30 bg-[#fef2f2] text-[11px] font-medium text-[#dc2626] hover:bg-[#fee2e2] inline-flex items-center gap-1 transition-colors duration-150 cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                                <span>0x</span>
                              </button>
                            )}
                            <button
                              ref={attachExcludeTutorialRef ? excludeTargetRef : undefined}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleToggleExclude(picker);
                              }}
                              title="Kecualikan secara universal hari ini (berlaku untuk semua PC admin)"
                              aria-label={`Kecualikan ${picker.staffName}`}
                              className="h-8 px-2.5 rounded-md border border-[#171717]/10 dark:border-white/[0.08] bg-white dark:bg-[#232325] text-xs font-medium text-[#525252] dark:text-[#a1a1a6] hover:text-[#dc2626] dark:hover:text-[#e5484d] hover:border-[#dc2626]/30 dark:hover:border-[#e5484d]/30 hover:bg-[#fef2f2] dark:hover:bg-[#e5484d]/10 inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer"
                            >
                              <UserX className="w-3.5 h-3.5" strokeWidth={1.5} />
                              <span className="hidden sm:inline">Kecualikan</span>
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-4 pb-3 pt-1 border-t border-dashed border-[#171717]/10 dark:border-white/[0.08] bg-[#fafafa] dark:bg-[#141415]/80">
                            <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                              <span className="text-[11px] font-medium text-[#525252] dark:text-[#a1a1a6]">
                                Rincian Batch Dikerjakan ({pickerLogs.length}/{picker.assignCount} tercatat)
                              </span>
                              {pickerLogs.length < picker.assignCount && (
                                <button
                                  type="button"
                                  disabled={backfillingKey !== null}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleBackfillFromR2(picker, rowKey);
                                  }}
                                  className="h-6 px-2 rounded border border-[#171717]/15 dark:border-white/[0.15] bg-white dark:bg-[#232325] text-[10px] font-medium text-[#171717] dark:text-[#ededed] hover:bg-[#f4f4f5] dark:hover:bg-[#2e2e32] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`w-3 h-3 ${backfillingKey === rowKey ? 'animate-spin' : ''}`}
                                    strokeWidth={1.5}
                                  />
                                  <span>
                                    {backfillingKey === rowKey
                                      ? `Melacak R2 (${backfillProgress?.scanned ?? 0}/${backfillProgress?.total ?? '?'}) · ketemu ${backfillProgress?.foundForTarget ?? 0}`
                                      : 'Lacak dari Arsip R2'}
                                  </span>
                                </button>
                              )}
                            </div>
                            {pickerLogs.length === 0 ? (
                              <p className="text-[11px] text-[#737373] dark:text-[#85858b] py-1">
                                Belum ada rincian file untuk {picker.assignCount}x ini. Klik <strong>Lacak dari Arsip R2</strong> di atas untuk mencari batch sebelumnya dari arsip PDF hari ini.
                              </p>
                            ) : (
                              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                                {pickerLogs.map((log) => {
                                  const wibTime = log.claimedAt
                                    ? new Date(log.claimedAt).toLocaleTimeString('id-ID', {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                        timeZone: 'Asia/Jakarta',
                                      })
                                    : '';
                                  const pdfText =
                                    log.pdfFilenames.length > 0
                                      ? log.pdfFilenames.join(', ')
                                      : 'Resi PDF';
                                  return (
                                    <div
                                      key={log.key}
                                      className="rounded-lg border border-[#171717]/10 dark:border-white/[0.08] bg-white dark:bg-[#19191b] px-2.5 py-2 text-[11px]"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <span className="font-['IBM_Plex_Mono',monospace] font-semibold text-[#171717] dark:text-[#ededed] shrink-0">
                                            #{log.claimSeq}
                                          </span>
                                          <span className="px-1.5 py-0.5 rounded bg-[#f4f4f5] dark:bg-white/[0.08] text-[#525252] dark:text-[#a1a1a6] font-medium shrink-0">
                                            {log.source}
                                            {log.batchNumber ? ` · Batch ${log.batchNumber}` : ''}
                                          </span>
                                          {typeof log.matchedCount === 'number' && (
                                            <span className="px-1.5 py-0.5 rounded bg-[#f0fdf4] dark:bg-[#4cc38a]/10 text-[#15803d] dark:text-[#4cc38a] font-medium tabular-nums shrink-0">
                                              {log.matchedCount} resi
                                            </span>
                                          )}
                                        </div>
                                        {wibTime && (
                                          <span className="font-['IBM_Plex_Mono',monospace] text-[#737373] dark:text-[#85858b] shrink-0 tabular-nums">
                                            {wibTime} WIB
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-1 flex items-start gap-1.5 text-[#171717] dark:text-[#ededed]">
                                        <FileText className="w-3 h-3 text-[#737373] shrink-0 mt-0.5" strokeWidth={1.5} />
                                        <span className="truncate font-medium" title={pdfText}>
                                          {pdfText}
                                        </span>
                                      </div>
                                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#737373] dark:text-[#85858b]">
                                        <span className="truncate max-w-[220px]" title={log.excelFilename}>
                                          Excel: {log.excelFilename}
                                        </span>
                                        {log.warehouseName && <span>· {log.warehouseName}</span>}
                                        {log.claimedBy && <span>· Oleh {log.claimedBy}</span>}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Daftar picker yang dikecualikan pada shift ini */}
              {excludedItems.length > 0 && (
                <div className="border-t border-[#171717]/10 dark:border-white/[0.08] bg-[#fafafa] dark:bg-[#141415]">
                  <div className="px-4 py-2 text-xs font-medium text-[#737373] dark:text-[#85858b] flex items-center justify-between">
                    <span>Dikecualikan hari ini</span>
                    <span className="tabular-nums">{excludedItems.length}</span>
                  </div>
                  <div className="divide-y divide-[#171717]/[0.05] dark:divide-white/[0.05]">
                    {excludedItems.map((picker) => {
                      const excludedMeta = data?.excludedMeta?.[picker.staffName];
                      return (
                      <div
                        key={`excluded-${picker.shiftKey}-${picker.staffName}`}
                        className="min-h-[44px] px-4 py-2 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm text-[#737373] dark:text-[#85858b] line-through truncate">
                              {picker.staffName}
                            </span>
                            <span className="text-xs text-[#737373] dark:text-[#85858b] tabular-nums">
                              {picker.assignCount}x
                            </span>
                          </div>
                          {excludedMeta?.excludedBy && (
                            <p className="text-[11px] text-[#737373] dark:text-[#85858b] truncate">
                              Dikecualikan oleh {excludedMeta.excludedBy}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleToggleExclude(picker)}
                          title="Aktifkan kembali untuk semua PC hari ini"
                          aria-label={`Pulihkan ${picker.staffName}`}
                          className="h-8 px-2.5 rounded-md border border-[#171717]/12 dark:border-white/[0.1] bg-white dark:bg-[#232325] text-xs font-medium text-[#171717] dark:text-[#ededed] hover:bg-[#f4f4f5] dark:hover:bg-white/[0.08] inline-flex items-center gap-1.5 transition-colors duration-150 shrink-0 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>Pulihkan</span>
                        </button>
                      </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f0f10]/55 p-3 sm:p-5"
      onClick={() => {
        if (!showTutorial) onClose();
      }}
    >
      <div
        ref={modalBoxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-modal-title"
        className="relative w-[97vw] max-w-[1440px] h-[90vh] max-h-[90vh] bg-white dark:bg-[#19191b] rounded-2xl shadow-[0_8px_24px_rgba(0,0,0,0.08)] border border-[#171717]/10 dark:border-white/[0.08] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#171717]/8 dark:border-white/[0.08] flex items-center justify-between gap-4 bg-white dark:bg-[#19191b] shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h3
                id="picker-modal-title"
                className="text-base font-medium text-[#171717] dark:text-[#ededed]"
              >
                Pilih Picker Aktif Hari Ini
              </h3>
              <span className="text-xs text-[#525252] dark:text-[#a1a1a6] bg-[#f4f4f5] dark:bg-[#232325] border border-[#171717]/8 dark:border-white/[0.08] px-2 py-0.5 rounded-md">
                Sinkron langsung
              </span>
              {devModeNew && (
                <span className="text-[11px] font-['IBM_Plex_Mono',monospace] font-medium text-[#dc2626] bg-[#fef2f2] border border-[#dc2626]/25 px-2 py-0.5 rounded-md">
                  DEV MENU
                </span>
              )}
              {activeLockedShift && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#171717] dark:text-[#ededed] bg-[#f4f4f5] dark:bg-[#232325] border border-[#171717]/12 dark:border-white/[0.1] px-2 py-0.5 rounded-md">
                  <Lock className="w-3.5 h-3.5 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                  <span>Fokus: {getShiftLabel(activeLockedShift)}</span>
                </span>
              )}
            </div>
            <p className="text-xs text-[#737373] dark:text-[#85858b] mt-1 tabular-nums">
              {data?.today
                ? `${data.today.dayLabel}, ${data.today.workDate} · ${data.pickers.length} picker masuk${totalExcludedToday > 0 ? ` · ${totalExcludedToday} dikecualikan` : ''}`
                : 'Memuat jadwal picker dari server'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden lg:inline text-xs text-[#737373] dark:text-[#85858b] mr-1">
              Untuk karyawan yang tidak ada di daftar
            </span>
            <button
              ref={addPickerTargetRef}
              type="button"
              onClick={() => {
                setShowAddPickerForm((prev) => !prev);
                setAddPickerError(null);
                if (activeLockedShift === 'akmal' || activeLockedShift === 'rian') {
                  setNewPickerShift(activeLockedShift);
                }
              }}
              className={`h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border transition-colors duration-150 cursor-pointer ${
                showAddPickerForm
                  ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415] border-[#171717] dark:border-[#ededed]'
                  : 'text-[#171717] dark:text-[#ededed] bg-[#fafafa] dark:bg-[#232325] hover:bg-[#f4f4f5] dark:hover:bg-white/[0.1] border-[#171717]/15 dark:border-white/[0.12]'
              }`}
              title="Tambah picker baru atau picker tuker off untuk hari ini"
            >
              <UserPlus className="w-4 h-4" strokeWidth={1.75} />
              <span>Tambah Picker</span>
            </button>
            <button
              type="button"
              onClick={openTutorialLayer}
              className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#171717] dark:text-[#ededed] bg-[#fafafa] dark:bg-[#232325] hover:bg-[#f4f4f5] dark:hover:bg-white/[0.1] rounded-lg border border-[#171717]/15 dark:border-white/[0.12] transition-colors duration-150 cursor-pointer"
              title="Buka ulang tutorial penggunaan modal picker"
              aria-label="Buka tutorial"
            >
              <HelpCircle className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.75} />
              <span>Tutorial</span>
            </button>
            <button
              type="button"
              onClick={() => loadPickers(false)}
              disabled={loading}
              className="w-9 h-9 grid place-items-center text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717] dark:hover:text-[#ededed] hover:bg-[#f4f4f5] dark:hover:bg-[#232325] rounded-lg transition-colors duration-150 cursor-pointer"
              title="Muat ulang data picker"
              aria-label="Muat ulang data picker"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 grid place-items-center text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717] dark:hover:text-[#ededed] hover:bg-[#f4f4f5] dark:hover:bg-[#232325] rounded-lg transition-colors duration-150 cursor-pointer"
              title="Tutup"
              aria-label="Tutup modal"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Bar Kunci Shift Per-PC + Status Pengecualian */}
        <div className="px-6 py-3 bg-[#fafafa] dark:bg-[#141415] border-b border-[#171717]/8 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                if (activeLockedShift) {
                  handleSetLockedShift(null);
                } else {
                  handleSetLockedShift('all');
                }
              }}
              title={
                activeLockedShift
                  ? 'Fokus shift PC ini aktif (klik untuk lepas kunci)'
                  : 'Klik untuk fokus ke Semua Shift atau pilih salah satu shift di samping'
              }
              className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                activeLockedShift
                  ? 'bg-[#171717]/5 dark:bg-white/[0.08] text-[#171717] dark:text-[#ededed] border-[#171717]/20 dark:border-white/[0.15]'
                  : 'bg-white dark:bg-[#232325] text-[#525252] dark:text-[#a1a1a6] border-[#171717]/12 dark:border-white/[0.1] hover:text-[#171717]'
              }`}
            >
              {activeLockedShift ? (
                <Lock className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <Unlock className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
              <span>Fokus shift PC ini</span>
            </button>

            <div
              ref={shiftTargetRef}
              className="inline-flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                onClick={() => handleSetLockedShift('akmal')}
                className={`h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${
                  activeLockedShift === 'akmal'
                    ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415] border-[#171717] dark:border-[#ededed]'
                    : 'bg-white dark:bg-[#232325] text-[#525252] dark:text-[#a1a1a6] border-[#171717]/15 dark:border-white/[0.1] hover:text-[#171717] dark:hover:text-[#ededed] hover:border-[#171717]/30'
                }`}
              >
                <span>Shift Akmal ({akmalAll.length})</span>
              </button>

              <button
                type="button"
                onClick={() => handleSetLockedShift('rian')}
                className={`h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${
                  activeLockedShift === 'rian'
                    ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415] border-[#171717] dark:border-[#ededed]'
                    : 'bg-white dark:bg-[#232325] text-[#525252] dark:text-[#a1a1a6] border-[#171717]/15 dark:border-white/[0.1] hover:text-[#171717] dark:hover:text-[#ededed] hover:border-[#171717]/30'
                }`}
              >
                <span>Shift Rian ({rianAll.length})</span>
              </button>

              <button
                type="button"
                onClick={() => handleSetLockedShift('all')}
                className={`h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                  activeLockedShift === 'all'
                    ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415] border-[#171717] dark:border-[#ededed]'
                    : 'bg-white dark:bg-[#232325] text-[#525252] dark:text-[#a1a1a6] border-[#171717]/15 dark:border-white/[0.1] hover:text-[#171717] dark:hover:text-[#ededed] hover:border-[#171717]/30'
                }`}
              >
                <span>Semua Shift</span>
              </button>

              <span className="text-xs text-[#737373] dark:text-[#85858b] pl-1">
                Untuk shift gabungan (Akmal + Rian)
              </span>
            </div>

            {activeLockedShift && (
              <button
                type="button"
                onClick={() => handleSetLockedShift(null)}
                className="h-8 px-2.5 rounded-lg border border-[#171717]/12 dark:border-white/[0.1] bg-white dark:bg-[#232325] text-xs font-medium text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717] dark:hover:text-[#ededed] inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer"
                title="Lepas kunci shift pada PC ini"
              >
                <Unlock className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Lepas</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            {totalExcludedToday > 0 && (
              <button
                type="button"
                onClick={handleRestoreAllExcluded}
                className="h-8 px-2.5 rounded-md text-xs font-medium text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717] dark:hover:text-[#ededed] bg-white dark:bg-[#232325] border border-[#171717]/10 dark:border-white/[0.08] inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="tabular-nums">Pulihkan semua ({totalExcludedToday})</span>
              </button>
            )}
            <span className="text-xs text-[#737373] dark:text-[#85858b]">
              Fokus shift khusus PC ini · Pengecualian berlaku untuk semua PC hari ini
            </span>
          </div>
        </div>

        {/* Toolbar: Pencarian + Pilih Otomatis */}
        <div className="px-6 py-3 bg-white dark:bg-[#19191b] border-b border-[#171717]/8 dark:border-white/[0.08] flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
          <div ref={searchTargetRef} className="relative flex-1">
            <Search
              className="w-4 h-4 text-[#737373] dark:text-[#85858b] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.5}
            />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val.trim().toLowerCase() === 'devmenu') {
                    setDevModeNew((prev) => !prev);
                    setSearch('');
                    return;
                  }
                  setSearch(val);
                }}
                placeholder="Cari nama picker"
              className="w-full h-10 pl-9 pr-9 text-sm bg-[#fafafa] focus:bg-white dark:bg-[#232325] dark:focus:bg-[#232325] text-[#171717] dark:text-[#ededed] placeholder:text-[#737373] dark:placeholder:text-[#85858b] border border-[#171717]/15 dark:border-white/[0.1] rounded-lg outline-none focus:border-[#171717]/40 dark:focus:border-white/30 transition-colors duration-150"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Hapus pencarian"
                title="Hapus pencarian"
                className="w-7 h-7 grid place-items-center rounded-md text-[#737373] dark:text-[#85858b] hover:text-[#171717] dark:hover:text-[#ededed] hover:bg-[#f4f4f5] dark:hover:bg-white/[0.08] absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors duration-150 cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            )}
          </div>

          <button
            ref={autoPickTargetRef}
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
            className="h-10 px-4 rounded-lg bg-[#171717] hover:bg-[#262626] dark:bg-[#ededed] dark:hover:bg-white disabled:bg-[#e5e5e5] dark:disabled:bg-[#2b2b2f] disabled:text-[#737373] dark:disabled:text-[#85858b] text-white dark:text-[#141415] text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors duration-150 shrink-0 cursor-pointer disabled:cursor-not-allowed tabular-nums"
          >
            <UserCheck className="w-4 h-4" strokeWidth={1.5} />
            <span>
              {recommended
                ? `Pilih Otomatis: ${recommended.staffName} (${recommended.assignCount}x · ${recommended.shiftLabel})`
                : 'Tidak ada picker tersedia'}
            </span>
          </button>
        </div>

        {/* Note Khusus Tombol Kecualikan */}
        <div className="px-6 py-2 bg-[#fafafa] dark:bg-[#141415] border-b border-[#171717]/8 dark:border-white/[0.08] flex items-center gap-2 text-xs text-[#525252] dark:text-[#a1a1a6] shrink-0">
          <UserX className="w-3.5 h-3.5 text-[#737373] dark:text-[#85858b] shrink-0" strokeWidth={1.5} />
          <span>
            <strong className="font-medium text-[#171717] dark:text-[#ededed]">Catatan Kecualikan:</strong>{' '}
            Tekan Kecualikan bila picker tidak masuk atau dialihkan tugas hari ini agar tidak masuk pembagian otomatis. Berlaku serentak di semua PC admin hari ini (gunakan Pulihkan untuk mengaktifkan kembali).
          </span>
        </div>

        {/* Form Tambah Picker Manual (harian, otomatis HURUF BESAR) */}
        {showAddPickerForm && (
          <form
            onSubmit={handleAddExtraPicker}
            className="px-6 py-3 bg-[#fafafa] dark:bg-[#141415] border-b border-[#171717]/10 dark:border-white/[0.08] flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0"
          >
            <div className="flex-1 min-w-0">
              <input
                type="text"
                autoFocus
                value={newPickerName}
                onChange={(e) => {
                  setNewPickerName(e.target.value.toUpperCase());
                  if (addPickerError) setAddPickerError(null);
                }}
                placeholder="Ketik nama picker baru / tuker off (otomatis HURUF BESAR)"
                style={{ textTransform: 'uppercase' }}
                className="w-full h-9 px-3 text-xs font-medium bg-white dark:bg-[#232325] text-[#171717] dark:text-[#ededed] placeholder:text-[#737373] placeholder:font-normal border border-[#171717]/15 dark:border-white/[0.12] rounded-lg outline-none focus:border-[#171717] dark:focus:border-white/30"
              />
            </div>
            <div className="inline-flex rounded-lg border border-[#171717]/12 dark:border-white/[0.1] bg-white dark:bg-[#232325] p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setNewPickerShift('akmal')}
                className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  newPickerShift === 'akmal'
                    ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415]'
                    : 'text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717]'
                }`}
              >
                Shift Akmal
              </button>
              <button
                type="button"
                onClick={() => setNewPickerShift('rian')}
                className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  newPickerShift === 'rian'
                    ? 'bg-[#171717] dark:bg-[#ededed] text-white dark:text-[#141415]'
                    : 'text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717]'
                }`}
              >
                Shift Rian
              </button>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={addingPicker || !newPickerName.trim()}
                className="h-9 px-3.5 rounded-lg bg-[#171717] hover:bg-[#262626] dark:bg-[#ededed] dark:hover:bg-white text-white dark:text-[#141415] text-xs font-medium disabled:opacity-50 cursor-pointer transition-colors"
              >
                {addingPicker ? 'Menyimpan…' : 'Simpan Picker'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddPickerForm(false);
                  setNewPickerName('');
                  setAddPickerError(null);
                }}
                className="h-9 px-3 rounded-lg border border-[#171717]/15 dark:border-white/[0.1] bg-white dark:bg-[#232325] text-xs font-medium text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717] cursor-pointer"
              >
                Batal
              </button>
            </div>
            {addPickerError && (
              <span className="text-[11px] text-[#dc2626] font-medium">{addPickerError}</span>
            )}
          </form>
        )}

        {/* Peringatan / Error */}
        {data?.error && (
          <div className="mx-6 mt-3 p-3 rounded-lg bg-[#fef2f2] border border-[#fecaca] text-xs text-[#dc2626] flex items-start gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
            <span>{data.error}</span>
          </div>
        )}

        {data && !data.error && (!data.claimsTableReady || !data.exclusionsTableReady) && (
          <div className="mx-6 mt-3 p-3 rounded-lg bg-[#fffbeb] dark:bg-amber-500/10 border border-[#fde68a] dark:border-amber-500/25 text-xs text-[#92400e] dark:text-amber-300 flex items-start gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
            <span>
              {!data.claimsTableReady
                ? 'Tabel picker_daily_claims & picker_daily_exclusions belum lengkap di Supabase VPS.'
                : 'Tabel picker_daily_exclusions belum dibuat di Supabase VPS (pengecualian sementara hanya lokal PC ini).'}{' '}
              Jalankan file <code>create_picker_daily_claims_table.sql</code> di SQL Editor VPS agar
              sinkron universal antar semua PC.
            </span>
          </div>
        )}

        {/* Dua Kolom Shift */}
        <div
          ref={columnsFallbackRef}
          className="p-6 flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 gap-5 overflow-hidden bg-[#fafafa] dark:bg-[#141415]"
        >
          {renderShiftColumn('akmal', 'Shift Akmal', akmalFiltered, akmalAll)}
          {renderShiftColumn('rian', 'Shift Rian', rianFiltered, rianAll)}
        </div>

        {/* Layer Panduan / Tutorial Full-Layar (/unslop Graphite) */}
        {showTutorial && (
          <div
            ref={tutorialOverlayRef}
            role="region"
            aria-label="Panduan penggunaan pemilih picker"
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-0 z-[70] flex flex-col justify-end overflow-y-auto bg-[#0f0f10]/75 lg:bg-transparent"
          >
            {/* Scrim spotlight full-layar + garis ortogonal SVG */}
            {calloutGeo && (
              <div className="hidden lg:block fixed inset-0 pointer-events-none">
                <svg
                  width={calloutGeo.modalW}
                  height={calloutGeo.modalH}
                  className="fixed inset-0 w-full h-full"
                >
                  <defs>
                    <mask id="picker-tutorial-spotlight">
                      <rect x="0" y="0" width={calloutGeo.modalW} height={calloutGeo.modalH} fill="white" />
                      {calloutGeo.lines.map((item) => (
                        <rect
                          key={`cut-${item.id}`}
                          x={item.targetBox.left - 4}
                          y={item.targetBox.top - 4}
                          width={item.targetBox.width + 8}
                          height={item.targetBox.height + 8}
                          rx={8}
                          fill="black"
                        />
                      ))}
                    </mask>
                  </defs>
                  <rect
                    x="0"
                    y="0"
                    width={calloutGeo.modalW}
                    height={calloutGeo.modalH}
                    fill="rgba(15, 15, 16, 0.74)"
                    mask="url(#picker-tutorial-spotlight)"
                  />
                  {calloutGeo.lines.map((item) => (
                    <g key={`line-${item.id}`}>
                      <circle cx={item.sx} cy={item.sy} r={3.5} fill="#ffffff" />
                      <polyline
                        fill="none"
                        stroke="#ffffff"
                        strokeOpacity={0.9}
                        strokeWidth={1.5}
                        points={item.points}
                      />
                      <circle cx={item.dx} cy={item.dy} r={3} fill="#ffffff" />
                    </g>
                  ))}
                </svg>

                {calloutGeo.lines.map((item) => (
                  <div
                    key={`spot-${item.id}`}
                    style={{
                      left: item.targetBox.left - 4,
                      top: item.targetBox.top - 4,
                      width: item.targetBox.width + 8,
                      height: item.targetBox.height + 8,
                    }}
                    className="fixed rounded-lg border-2 border-white shadow-[0_0_0_1px_rgba(23,23,23,0.18)]"
                  >
                    <span className="absolute -top-3 left-1.5 px-1.5 py-0.5 rounded bg-[#171717] text-white border border-white/80 font-['IBM_Plex_Mono',monospace] text-[10px] font-medium leading-none tabular-nums">
                      {item.num}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* 5 Kartu keterangan fitur full-width + bar hitung mundur */}
            <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pb-4 sm:pb-6 flex flex-col gap-3 mt-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div
                  ref={card1Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      01
                    </span>
                    <Lock className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Kunci shift PC ini</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    Pilih dan kunci shift yang ditangani komputer ini lebih dulu agar nama picker terisi otomatis merata. Tersimpan khusus PC ini dan reset tiap ganti hari WIB
                  </p>
                </div>

                <div
                  ref={card2Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      02
                    </span>
                    <Search className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Pencarian cepat</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    Ketik nama picker untuk menyaring kedua shift, lalu klik ikon silang untuk menghapus pencarian. Kolom cari selalu kembali kosong saat modal ditutup
                  </p>
                </div>

                <div
                  ref={card3Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      03
                    </span>
                    <UserPlus className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Tambah picker harian</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    Klik Tambah Picker bila ada picker baru masuk atau yang seharusnya off ikut bekerja karena tuker off. Nama otomatis huruf besar dan sinkron ke semua PC hari ini
                  </p>
                </div>

                <div
                  ref={card4Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      04
                    </span>
                    <UserX className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Kecualikan staf hari ini</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    Tekan Kecualikan bila picker tidak masuk atau dialihkan tugas hari ini agar tidak masuk pembagian otomatis. Berlaku serentak di semua PC admin hari ini
                  </p>
                </div>

                <div
                  ref={card5Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      05
                    </span>
                    <UserCheck className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Pilih otomatis &amp; rincian</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    Klik Pilih Otomatis untuk mengambil picker giliran paling sedikit (0x · Siap), klik nama langsung untuk memilih, atau klik angka 1x/8x untuk melihat rincian batch
                  </p>
                </div>
              </div>

              {/* Footer hitung mundur 7 detik */}
              <div className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] overflow-hidden shadow-[0_10px_28px_rgba(0,0,0,0.28)]">
                <div className="h-1 w-full bg-[#e4e4e7] dark:bg-white/[0.08]">
                  <div
                    className="h-full w-full bg-[#171717] dark:bg-[#ededed] origin-left transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      transform: `scaleX(${(TUTORIAL_DURATION_SEC - tutorialCountdown) / TUTORIAL_DURATION_SEC})`,
                    }}
                  />
                </div>
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-xs text-[#525252] dark:text-[#a1a1a6] tabular-nums">
                    <Clock className="w-4 h-4 text-[#737373] dark:text-[#85858b] shrink-0" strokeWidth={1.5} />
                    {tutorialCountdown > 0 ? (
                      <span>
                        Mohon baca panduan di atas sebelum melanjutkan ·{' '}
                        <strong className="font-medium text-[#171717] dark:text-[#ededed]">
                          {tutorialCountdown} detik tersisa
                        </strong>
                      </span>
                    ) : (
                      <span className="text-[#171717] dark:text-[#ededed] font-medium">
                        Panduan selesai dibaca · tutup lapisan ini untuk memakai pemilih picker
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={tutorialCountdown > 0}
                    onClick={closeTutorialLayer}
                    className={`h-9 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-2 transition-colors duration-150 tabular-nums shrink-0 ${
                      tutorialCountdown > 0
                        ? 'bg-[#f4f4f5] text-[#737373] border border-[#171717]/10 dark:bg-[#232325] dark:text-[#85858b] dark:border-white/[0.08] cursor-not-allowed'
                        : 'bg-[#171717] hover:bg-[#262626] text-white dark:bg-[#ededed] dark:hover:bg-white dark:text-[#141415] cursor-pointer'
                    }`}
                  >
                    <Check className="w-4 h-4" strokeWidth={1.5} />
                    <span>
                      {tutorialCountdown > 0
                        ? `Mengerti, tutup panduan (${tutorialCountdown}d)`
                        : 'Mengerti, tutup panduan'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
