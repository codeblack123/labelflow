import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  Trash2,
} from 'lucide-react';
import {
  ActivePickerItem,
  FetchActivePickersResult,
  LockedShift,
  PickerShiftDef,
  ShiftKey,
  addExtraPickerForToday,
  clearExcludedPickers,
  fetchActivePickersWithScores,
  getBranchShifts,
  getExcludedPickers,
  getLeastAssignedPicker,
  getLockedShift,
  getShiftLabel,
  getTodayJakartaInfo,
  isShiftlessBranch,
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
  deletePickerClaimLogAndDecrement,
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
  user?: { username?: string; role?: string; assigned_warehouses?: string[] } | null;
  workDate?: string;
  onWorkDateChange?: (workDate: string) => void;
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
  workDate: controlledWorkDate,
  onWorkDateChange,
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
  const [newPickerShift, setNewPickerShift] = useState<ShiftKey>(
    () => getBranchShifts()[0]?.key ?? 'akmal'
  );
  const [addingPicker, setAddingPicker] = useState(false);
  const [addPickerError, setAddPickerError] = useState<string | null>(null);
  const [deletingLogKey, setDeletingLogKey] = useState<string | null>(null);
  const [internalWorkDate, setInternalWorkDate] = useState<string>(() => getTodayJakartaInfo().workDate);
  const canCancelClaimLog = Boolean(user?.username);

  const todayWibDate = getTodayJakartaInfo().workDate;
  const workDateInputId = useId();
  const activeWorkDate = controlledWorkDate ?? internalWorkDate;
  const isTodayWorkDate = activeWorkDate === todayWibDate;
  const activeWorkDateRef = useRef<string>(activeWorkDate);

  const setActiveWorkDate = (next: string) => {
    setInternalWorkDate(next);
    if (onWorkDateChange) onWorkDateChange(next);
  };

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
  const expandedDrawerRef = useRef<HTMLDivElement | null>(null);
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
    setInternalLockedShift(nextShift);
    setLockedShift(nextShift);
    if (onLockShiftChange) {
      window.setTimeout(() => {
        onLockShiftChange(nextShift);
      }, 0);
    }
  };

  const loadPickers = async (silent = false) => {
    if (!silent) setLoading(true);
    const targetDate = activeWorkDateRef.current;
    try {
      const [res, logs] = await Promise.all([
        fetchActivePickersWithScores(targetDate),
        fetchPickerClaimLogsForDate(targetDate),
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
      setDevModeNew(false);
      return;
    }
    setSearch('');
    setInternalLockedShift(getLockedShift());
    activeWorkDateRef.current = activeWorkDate;
    setPersistedExcluded(getExcludedPickers(activeWorkDate));
    void loadPickers(false);
    window.setTimeout(() => {
      modalBoxRef.current?.focus();
    }, 0);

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
      void loadPickers(true);
    });
    const onExcludedEvent = () => {
      setPersistedExcluded(getExcludedPickers(activeWorkDateRef.current));
    };
    const onWindowFocus = () => {
      void loadPickers(true);
    };
    const pollInterval = window.setInterval(() => {
      setInternalLockedShift(getLockedShift());
      void loadPickers(true);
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
    if (activeWorkDateRef.current === activeWorkDate) return;
    activeWorkDateRef.current = activeWorkDate;
    if (!isOpen) return;
    setExpandedPickerKey(null);
    autoBackfilledKeysRef.current.clear();
    void loadPickers(false);
  }, [activeWorkDate, isOpen]);

  useEffect(() => {
    if (!expandedPickerKey) return;
    const raf = requestAnimationFrame(() => {
      expandedDrawerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [expandedPickerKey, claimLogs.length]);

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

    const shiftlessNow = isShiftlessBranch();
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
        num: shiftlessNow ? '01' : '02',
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
        num: shiftlessNow ? '02' : '03',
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
        num: shiftlessNow ? '03' : '04',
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
        num: shiftlessNow ? '04' : '05',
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

      const targetEl = e.target as HTMLElement | null;
      const isModalTextInput =
        targetEl === searchInputRef.current ||
        (targetEl instanceof HTMLInputElement && targetEl.closest('form') !== null) ||
        targetEl instanceof HTMLTextAreaElement;

      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.length === 1 &&
        !isModalTextInput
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

  const shifts = useMemo<PickerShiftDef[]>(() => getBranchShifts(), [data?.branchKey]);
  const shiftless = useMemo(() => isShiftlessBranch(), [data?.branchKey]);
  const shiftBuckets = useMemo(() => {
    const map = new Map<string, { all: ActivePickerItem[]; filtered: ActivePickerItem[] }>();
    for (const s of shifts) {
      map.set(s.key, {
        all: (data?.pickers ?? []).filter((p) => p.shiftKey === s.key),
        filtered: filtered.filter((p) => p.shiftKey === s.key),
      });
    }
    return map;
  }, [shifts, data, filtered]);

  const maxAssignCount = useMemo(() => {
    const counts = (data?.pickers ?? []).map((p) => p.assignCount);
    return Math.max(1, ...counts);
  }, [data]);

  const recommended = useMemo(
    () => getLeastAssignedPicker(data?.pickers ?? [], combinedExcluded, activeLockedShift, activeWorkDate),
    [data, combinedExcluded, activeLockedShift, activeWorkDate]
  );

  const handleToggleExclude = async (picker: ActivePickerItem) => {
    const res = await toggleExcludedPicker(
      picker.staffName,
      picker.shiftKey,
      userLabel,
      activeWorkDate
    );
    setPersistedExcluded(new Set(res.all));
    await loadPickers(true);
  };

  const handleRestoreAllExcluded = async () => {
    await clearExcludedPickers(activeWorkDate);
    setPersistedExcluded(new Set());
    await loadPickers(true);
  };

  const handleBackfillFromR2 = async (picker: ActivePickerItem, rowKey: string) => {
    if (backfillingKey) return;
    setBackfillingKey(rowKey);
    setBackfillProgress({ scanned: 0, total: 0, foundForTarget: 0, foundTotal: 0 });
    try {
      const res = await backfillPickerLogsFromR2History({
        workDate: activeWorkDate,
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

  const handleDeleteClaimLog = async (log: PickerClaimLogEntry, pickerNameLabel: string) => {
    const pdfLabel = log.pdfFilenames.length > 0 ? log.pdfFilenames.join(', ') : 'Resi PDF';
    const confirmed = window.confirm(
      `Batalkan catatan batch #${log.claimSeq} (${pdfLabel}) untuk ${pickerNameLabel}?\n\nHitungan giliran pada tanggal ini akan dikurangi 1x.`
    );
    if (!confirmed) return;
    setDeletingLogKey(log.key);
    try {
      const res = await deletePickerClaimLogAndDecrement(log);
      if (!res.ok) {
        alert(`Gagal membatalkan log batch: ${res.errorMessage || 'Unknown error'}`);
        return;
      }
      await loadPickers(true);
    } finally {
      setDeletingLogKey(null);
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
      const res = await addExtraPickerForToday(newPickerShift, clean, userLabel, activeWorkDate);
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
      const res = await resetShiftClaimCounts(targetShift, activeWorkDate, staffName);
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

    const shiftDef = shifts.find((s) => s.key === shiftKey);
    const dotColor = shiftDef?.color ?? '#737373';
    const isFirstColumn = shifts[0]?.key === shiftKey;
    const hideHeader = !title;

    return (
      <section
        aria-label={title || 'Daftar picker'}
        className={`flex flex-col min-h-0 min-w-0 ${
          isFirstColumn ? '' : 'border-t md:border-t-0 md:border-l border-[#e1e4e9] dark:border-[#262b33]'
        } ${isDimmedByOtherLock ? 'opacity-65 hover:opacity-100' : ''}`}
      >
        {/* Column header tenang (Warm Cream / Graphite) */}
        <div className={`px-6 py-3 bg-[#EFECE6]/70 dark:bg-[#141415] border-b border-[#E5E0D8] dark:border-white/[0.08] flex items-center justify-between gap-2.5 shrink-0 ${hideHeader ? 'hidden' : ''}`}>
          <div className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: dotColor }}
            />
            <h4 className="text-sm font-semibold text-[#171717] dark:text-[#ededed] truncate">
              {title}
            </h4>
            <span className="text-[13px] text-[#737373] dark:text-[#85858b] tabular-nums shrink-0">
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
                className="h-7 px-2.5 rounded-[6px] text-xs font-medium inline-flex items-center gap-1 border border-[#b42318]/30 bg-[#fdeceb] text-[#b42318] hover:bg-[#fbd7d4] transition-colors duration-150 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`w-3 h-3 ${resettingShift === shiftKey ? 'animate-spin' : ''}`} strokeWidth={1.6} />
                <span>{resettingShift === shiftKey ? 'Mereset…' : 'Reset 0x'}</span>
              </button>
            )}
            {!activeLockedShift && (
              <span className="hidden xl:inline text-[11px] font-medium text-[#b42318] dark:text-[#ff8a80] animate-pulse whitespace-nowrap select-none">
                Pilih salah satu shift, klik →
              </span>
            )}
            <button
              type="button"
              onClick={() => handleSetLockedShift(isShiftLocked ? null : shiftKey)}
              className={`h-7 px-2.5 rounded-[6px] text-xs font-medium inline-flex items-center gap-1.5 border transition-[background-color,border-color,color,transform] duration-100 active:scale-[0.97] shrink-0 cursor-pointer outline-none focus:outline-none ${
                isShiftLocked
                  ? 'bg-[#FFF7ED] dark:bg-[#EA580C]/15 border-[#EA580C]/50 dark:border-[#F97316]/60 text-[#C2410C] dark:text-[#FB923C]'
                  : 'bg-white dark:bg-[#1B1B1D] text-[#171717] dark:text-[#ededed] border-[#E5E0D8] dark:border-white/[0.12] hover:bg-[#F7F5F0] dark:hover:bg-[#232325]'
              }`}
              title={
                isShiftLocked
                  ? 'Shift ini dikunci pada PC ini (klik untuk lepas)'
                  : `Kunci ${title} pada PC ini`
              }
            >
              {isShiftLocked ? (
                <Lock className="w-3.5 h-3.5" strokeWidth={1.6} />
              ) : (
                <Unlock className="w-3.5 h-3.5" strokeWidth={1.6} />
              )}
              <span>{isShiftLocked ? 'Terkunci' : 'Kunci shift'}</span>
            </button>
          </div>
        </div>

        {/* List Picker (sticky table header sejajar presisi + scrollbar tipis) */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-white dark:bg-[#1B1B1D] [scrollbar-width:thin] [scrollbar-color:#d6d3cd_transparent] dark:[scrollbar-color:#343438_transparent]">
          <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_112px_auto] gap-3 items-center px-6 h-[32px] text-[12px] text-[#737373] dark:text-[#85858b] bg-[#FAF9F6]/95 dark:bg-[#1B1B1D]/95 backdrop-blur-sm border-b border-[#E5E0D8] dark:border-white/[0.08]">
            <span>Nama</span>
            <span>Terakhir di</span>
            <span>{isTodayWorkDate ? 'Giliran hari ini' : 'Giliran pada tanggal ini'}</span>
            <span className="w-[92px]" />
          </div>
          {activeItems.length === 0 && excludedItems.length === 0 ? (
            <div className="py-10 px-6 text-center text-[13px] text-[#7a828e] dark:text-[#79818d]">
              Tidak ada picker dengan nama itu.
            </div>
          ) : (
            <>
              {activeItems.length === 0 ? (
                <div className="py-8 px-6 text-center text-[13px] text-[#7a828e] dark:text-[#79818d]">
                  Semua picker pada daftar ini sedang dikecualikan.
                </div>
              ) : (
                <div>
                  {activeItems.map((picker, idx) => {
                    const isSelected =
                      currentPickerName?.trim().toUpperCase() === picker.staffName;
                    const isRecommended =
                      recommended?.shiftKey === picker.shiftKey &&
                      recommended?.staffName === picker.staffName;
                    const isZero = picker.assignCount === 0;
                    const attachExcludeTutorialRef = isFirstColumn && idx === 0;
                    const rowKey = `${picker.shiftKey}-${picker.staffName}`;
                    const isExpanded = !isZero && expandedPickerKey === rowKey;
                    const pickerLogs = isZero ? [] : (claimLogsMap.get(rowKey) || []);
                    const ratio = picker.assignCount / maxAssignCount;
                    const barColorClass =
                      ratio <= 0.6
                        ? 'bg-[#12906a] dark:bg-[#4cc38a]'
                        : ratio <= 0.85
                        ? 'bg-[#c58a0a] dark:bg-[#e5b43a]'
                        : 'bg-[#d9560f] dark:bg-[#f08a4b]';

                    return (
                      <div
                        key={rowKey}
                        className={`group/row relative border-b border-[#EFECE6] dark:border-white/[0.06] ${
                          isRecommended || isSelected
                            ? 'bg-[#FFF7ED]/70 dark:bg-[#EA580C]/[0.08]'
                            : 'hover:bg-[#FAF8F4] dark:hover:bg-white/[0.02]'
                        }`}
                      >
                        {(isRecommended || isSelected) && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#EA580C] dark:bg-[#F97316]"
                          />
                        )}

                        <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_112px_auto] gap-3 items-center px-6 min-h-[52px] py-1.5">
                          {/* Col 1: Nama */}
                          <button
                            type="button"
                            onClick={() => {
                              onSelect(picker);
                              onClose();
                            }}
                            className="text-left min-w-0 group cursor-pointer"
                          >
                            <span className="font-medium text-[#171717] dark:text-[#ededed] group-hover:underline underline-offset-3 truncate inline-flex items-center gap-1.5 max-w-full">
                              <span className="truncate">{picker.staffName}</span>
                              {isSelected && (
                                <Check
                                  className="w-3.5 h-3.5 text-[#12724f] dark:text-[#5fd0a0] shrink-0"
                                  strokeWidth={1.8}
                                />
                              )}
                              {isRecommended && !isSelected && (
                                <span className="text-[12px] font-medium text-[#C2410C] dark:text-[#FB923C] shrink-0">
                                  Berikutnya
                                </span>
                              )}
                              {picker.isExtra && (
                                <span className="text-[12px] font-medium text-[#737373] dark:text-[#85858b] shrink-0">
                                  Tambahan
                                </span>
                              )}
                            </span>
                          </button>

                          {/* Col 2: Terakhir di */}
                          <span className="text-[13px] text-[#7a828e] dark:text-[#79818d] truncate">
                            {picker.lastClaimedBy || '-'}
                          </span>

                          {/* Col 3: Giliran hari ini */}
                          {isZero ? (
                            <span className="text-[13px] font-medium text-[#12724f] dark:text-[#5fd0a0] px-1">
                              Siap, 0x
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-expanded={isExpanded}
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
                              title="Klik untuk melihat detail batch/custom resi pada tanggal ini"
                              className="flex items-center gap-2 p-1 rounded-[4px] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] text-[13px] text-[#4a515c] dark:text-[#a6adb8] cursor-pointer outline-none focus:outline-none focus-visible:outline-none"
                            >
                              <span className="flex-1 h-1 rounded-full bg-[#e6e9ee] dark:bg-[#262b33] overflow-hidden">
                                <span
                                  className={`block h-full rounded-full ${barColorClass}`}
                                  style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }}
                                />
                              </span>
                              <b className="font-medium min-w-[26px] text-right text-[#14171c] dark:text-[#eceef1] tabular-nums">
                                {picker.assignCount}x
                              </b>
                              <ChevronDown
                                className={`w-3 h-3 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-180' : ''
                                }`}
                                strokeWidth={1.6}
                              />
                            </button>
                          )}

                          {/* Col 4: Actions */}
                          <div className="flex items-center justify-end gap-1">
                            {devModeNew && !isZero && (
                              <button
                                type="button"
                                disabled={resettingShift !== null}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleResetShiftClaims(picker.shiftKey, picker.staffName);
                                }}
                                title={`Reset skor ${picker.staffName} menjadi 0x`}
                                className="h-7 px-1.5 rounded-[4px] border border-[#b42318]/30 bg-[#fdeceb] text-[11px] font-medium text-[#b42318] hover:bg-[#fbd7d4] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw className="w-3 h-3" strokeWidth={1.6} />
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
                              title="Kecualikan secara universal pada tanggal ini (berlaku untuk semua PC admin)"
                              aria-label={`Kecualikan ${picker.staffName}`}
                              className="h-7 px-2 rounded-[4px] text-[12px] text-[#9aa2ae] dark:text-[#6e7682] opacity-70 group-hover/row:opacity-100 hover:bg-[#fdeceb] dark:hover:bg-[#341a18] hover:text-[#b42318] dark:hover:text-[#ff8a80] inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer outline-none focus:outline-none"
                            >
                              <UserX className="w-3.5 h-3.5" strokeWidth={1.6} />
                              <span className="hidden sm:inline">Kecualikan</span>
                            </button>
                          </div>
                        </div>

                        {/* Expandable Rincian Batch Dikerjakan */}
                        {isExpanded && (
                          <div
                            ref={expandedDrawerRef}
                            className="px-6 py-3 bg-[#f5f6f8] dark:bg-[#101317] border-t border-[#e1e4e9] dark:border-[#262b33]"
                          >
                            <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                              <span className="text-[12px] font-medium text-[#4a515c] dark:text-[#a6adb8] tabular-nums">
                                {pickerLogs.length} dari {picker.assignCount} batch tercatat
                              </span>
                              <div className="flex items-center gap-1.5">
                                {pickerLogs.length < picker.assignCount && (
                                  <button
                                    type="button"
                                    disabled={backfillingKey !== null}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleBackfillFromR2(picker, rowKey);
                                    }}
                                    className="h-6 px-2 rounded-[4px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] text-[11px] font-medium text-[#14171c] dark:text-[#eceef1] hover:bg-[#f5f6f8] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <RefreshCw
                                      className={`w-3 h-3 ${backfillingKey === rowKey ? 'animate-spin' : ''}`}
                                      strokeWidth={1.6}
                                    />
                                    <span>
                                      {backfillingKey === rowKey
                                        ? `Melacak R2 (${backfillProgress?.scanned ?? 0}/${backfillProgress?.total ?? '?'}) · ketemu ${backfillProgress?.foundForTarget ?? 0}`
                                        : 'Lacak dari Arsip R2'}
                                    </span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedPickerKey(null);
                                  }}
                                  className="h-6 px-2 rounded-[4px] text-[11px] font-medium text-[#7a828e] hover:text-[#14171c] dark:hover:text-[#eceef1] cursor-pointer"
                                >
                                  Tutup
                                </button>
                              </div>
                            </div>

                            {pickerLogs.length === 0 ? (
                              <p className="text-[12px] text-[#7a828e] dark:text-[#79818d] py-1">
                                Belum ada rincian file untuk {picker.assignCount}x ini. Sedang atau klik <strong>Lacak dari Arsip R2</strong> untuk mencari dari arsip PDF pada tanggal ini.
                              </p>
                            ) : (
                              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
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
                                      className="rounded-[6px] border border-[#e1e4e9] dark:border-[#262b33] bg-white dark:bg-[#16191e] px-3 py-2"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-semibold text-[#4a515c] dark:text-[#a6adb8] bg-[#f5f6f8] dark:bg-[#101317] border border-[#e1e4e9] dark:border-[#262b33] px-1.5 py-0.5 rounded-[4px] shrink-0 tabular-nums">
                                            #{log.claimSeq}
                                          </span>
                                          <span
                                            className="text-[13px] font-medium text-[#14171c] dark:text-[#eceef1] truncate inline-flex items-center gap-1.5"
                                            title={pdfText}
                                          >
                                            <FileText className="w-3.5 h-3.5 text-[#7a828e] shrink-0" strokeWidth={1.5} />
                                            <span className="truncate">{pdfText}</span>
                                          </span>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                          {typeof log.matchedCount === 'number' && (
                                            <span className="text-[11px] font-medium text-[#12724f] dark:text-[#5fd0a0] bg-[#e7f5ee] dark:bg-[#14291f] px-1.5 py-0.5 rounded-[4px] tabular-nums">
                                              {log.matchedCount} resi
                                            </span>
                                          )}
                                          {wibTime && (
                                            <span className="font-['IBM_Plex_Mono',monospace] text-[11px] text-[#7a828e] dark:text-[#79818d] tabular-nums">
                                              {wibTime} WIB
                                            </span>
                                          )}
                                          {canCancelClaimLog && (
                                            <button
                                              type="button"
                                              disabled={deletingLogKey === log.key}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                void handleDeleteClaimLog(log, picker.staffName);
                                              }}
                                              title={`Batalkan log #${log.claimSeq} dan kurangi 1x giliran`}
                                              className="h-6 px-1.5 rounded-[4px] border border-[#DC2626]/25 bg-[#FEF2F2] hover:bg-[#FEE2E2] dark:bg-[#2a1518] dark:hover:bg-[#3a1b1f] dark:border-[#DC2626]/35 text-[#B91C1C] dark:text-[#f87171] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                            >
                                              <Trash2 className="w-3 h-3" strokeWidth={1.6} />
                                              <span>{deletingLogKey === log.key ? '…' : 'Batalkan'}</span>
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#7a828e] dark:text-[#79818d]">
                                        <span>
                                          {log.source}
                                          {log.batchNumber ? ` batch ${log.batchNumber}` : ''}
                                        </span>
                                        <span className="truncate max-w-[260px]" title={log.excelFilename}>
                                          · {log.excelFilename}
                                        </span>
                                        {log.claimedBy && <span>· {log.claimedBy}</span>}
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
            </>
          )}
        </div>

        {/* Collapsible Excluded Section */}
        {excludedItems.length > 0 && (
          <details className="group border-t border-[#cfd4db] dark:border-[#343a44] bg-[#f5f6f8] dark:bg-[#101317] shrink-0">
            <summary className="list-none [&::-webkit-details-marker]:hidden px-6 py-2.5 text-[13px] text-[#4a515c] dark:text-[#a6adb8] hover:bg-[#eceff3] dark:hover:bg-[#181c22] transition-colors duration-150 flex justify-between items-center cursor-pointer select-none">
              <span className="inline-flex items-center gap-2">
                <UserX className="w-3.5 h-3.5 text-[#7a828e] dark:text-[#79818d]" strokeWidth={1.6} aria-hidden="true" />
                <span className="font-medium text-[#14171c] dark:text-[#eceef1]">
                  {isTodayWorkDate ? 'Dikecualikan hari ini' : 'Dikecualikan pada tanggal ini'}
                </span>
                <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-1.5 py-0.5 rounded-[4px] bg-white dark:bg-[#16191e] border border-[#cfd4db] dark:border-[#343a44] text-[#4a515c] dark:text-[#a6adb8] tabular-nums">
                  {excludedItems.length}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#4a515c] dark:text-[#a6adb8]">
                <span className="group-open:hidden">Lihat &amp; pulihkan</span>
                <span className="hidden group-open:inline">Tutup</span>
                <ChevronDown className="w-3.5 h-3.5 transition-transform duration-150 group-open:rotate-180" strokeWidth={1.6} aria-hidden="true" />
              </span>
            </summary>
            <div className="max-h-40 overflow-y-auto">
              {excludedItems.map((picker) => {
                const excludedMeta = data?.excludedMeta?.[picker.staffName];
                return (
                  <div
                    key={`ex-${picker.shiftKey}-${picker.staffName}`}
                    className="flex justify-between items-center px-6 py-1.5 border-t border-[#e1e4e9] dark:border-[#262b33]"
                  >
                    <div className="min-w-0 pr-3">
                      <s className="text-[13px] text-[#7a828e] dark:text-[#79818d]">
                        {picker.staffName}
                      </s>
                      {excludedMeta?.excludedBy && (
                        <small className="block text-[12px] text-[#7a828e] dark:text-[#79818d] truncate">
                          Dikecualikan oleh {excludedMeta.excludedBy}
                        </small>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleExclude(picker)}
                      title="Aktifkan kembali untuk semua PC pada tanggal ini"
                      aria-label={`Pulihkan ${picker.staffName}`}
                      className="h-7 px-2.5 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] text-xs font-medium text-[#14171c] dark:text-[#eceef1] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" strokeWidth={1.6} />
                      <span>Pulihkan</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </details>
        )}
      </section>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f0f10]/55 p-3.5"
      onClick={() => {
        if (!showTutorial) onClose();
      }}
    >
      <div
        ref={modalBoxRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-modal-title"
        className="relative w-full max-w-[1320px] h-[min(92vh,880px)] bg-[#F7F5F0] dark:bg-[#141415] text-[#171717] dark:text-[#ededed] rounded-[12px] border border-[#E5E0D8] dark:border-white/[0.08] shadow-[0_24px_60px_rgba(0,0,0,0.22)] flex flex-col overflow-hidden outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex justify-between items-start gap-6 px-6 pt-5 pb-4 bg-white dark:bg-[#1B1B1D] shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h3
                id="picker-modal-title"
                className="text-[17px] font-semibold tracking-[-0.005em] text-[#14171c] dark:text-[#eceef1]"
              >
                Pilih picker aktif
              </h3>
              {devModeNew && (
                <span className="text-[11px] font-['IBM_Plex_Mono',monospace] font-medium text-[#b42318] bg-[#fdeceb] border border-[#b42318]/25 px-2 py-0.5 rounded-[4px]">
                  DEV MENU
                </span>
              )}
              {data?.branchLabel && (
                <span
                  title={`Sumber jadwal: ${data.scheduleTable}`}
                  className="text-[11px] font-['IBM_Plex_Mono',monospace] font-medium text-[#4a515c] dark:text-[#a6adb8] bg-[#f5f6f8] dark:bg-[#101317] border border-[#cfd4db] dark:border-[#343a44] px-2 py-0.5 rounded-[4px]"
                >
                  {data.branchLabel}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 mt-2 text-[13px] text-[#7a828e] dark:text-[#79818d] tabular-nums">
              <span className="inline-flex items-center gap-2">
                <label
                  htmlFor={workDateInputId}
                  className="text-[13px] text-[#4a515c] dark:text-[#a6adb8]"
                >
                  Tanggal operasional
                </label>
                <input
                  id={workDateInputId}
                  type="date"
                  value={activeWorkDate}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (next) setActiveWorkDate(next);
                  }}
                  className="h-[30px] px-2 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] text-[13px] text-[#14171c] dark:text-[#eceef1] tabular-nums outline-none focus:border-[#1f4fd8]"
                />
                <span className="text-[#4a515c] dark:text-[#a6adb8]">
                  {data?.today ? data.today.dayLabel : ''}
                </span>
                {!isTodayWorkDate && (
                  <button
                    type="button"
                    onClick={() => setActiveWorkDate(todayWibDate)}
                    className="h-[30px] px-2.5 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] text-[12px] font-medium text-[#14171c] dark:text-[#eceef1] cursor-pointer"
                  >
                    Kembali ke hari ini
                  </button>
                )}
              </span>
              <span className="text-[#cfd4db] dark:text-[#343a44]" aria-hidden="true">·</span>
              <span>
                <b className="font-medium text-[#4a515c] dark:text-[#a6adb8]">
                  {data?.pickers.length ?? 0}
                </b>{' '}
                picker masuk
              </span>
              <span className="text-[#cfd4db] dark:text-[#343a44]" aria-hidden="true">·</span>
              <span>
                <b className="font-medium text-[#4a515c] dark:text-[#a6adb8]">
                  {totalExcludedToday}
                </b>{' '}
                dikecualikan
              </span>
              <span className="text-[#cfd4db] dark:text-[#343a44]" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#12724f] dark:bg-[#5fd0a0]" />
                <span>Sinkron langsung</span>
              </span>
            </div>
            {!isTodayWorkDate && (
              <p className="mt-2 text-[12px] text-[#92400E] dark:text-[#fbbf24]">
                Tanggal operasional bukan hari ini. Klaim picker akan tercatat untuk {activeWorkDate}.
              </p>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              ref={addPickerTargetRef}
              type="button"
              onClick={() => {
                setShowAddPickerForm((prev) => !prev);
                setAddPickerError(null);
                if (activeLockedShift && activeLockedShift !== 'all') {
                  setNewPickerShift(activeLockedShift);
                }
              }}
              className={`h-[34px] px-3 rounded-[6px] border text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                showAddPickerForm
                  ? 'bg-[#14171c] dark:bg-[#eceef1] text-white dark:text-[#16191e] border-[#14171c] dark:border-[#eceef1]'
                  : 'bg-white dark:bg-[#16191e] text-[#14171c] dark:text-[#eceef1] border-[#cfd4db] dark:border-[#343a44] hover:bg-[#f5f6f8] dark:hover:bg-[#101317]'
              }`}
              title="Tambah picker baru atau picker tuker off untuk tanggal ini"
            >
              <UserPlus className="w-4 h-4" strokeWidth={1.6} />
              <span>Tambah picker</span>
            </button>
            <button
              type="button"
              onClick={openTutorialLayer}
              className="w-[34px] h-[34px] rounded-[6px] text-[#4a515c] dark:text-[#a6adb8] hover:text-[#14171c] dark:hover:text-[#eceef1] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] grid place-items-center transition-colors duration-150 cursor-pointer"
              title="Panduan"
              aria-label="Buka tutorial"
            >
              <HelpCircle className="w-4 h-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => void loadPickers(false)}
              disabled={loading}
              className="w-[34px] h-[34px] rounded-[6px] text-[#4a515c] dark:text-[#a6adb8] hover:text-[#14171c] dark:hover:text-[#eceef1] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] grid place-items-center transition-colors duration-150 cursor-pointer"
              title="Muat ulang data picker"
              aria-label="Muat ulang data picker"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={1.6}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-[34px] h-[34px] rounded-[6px] text-[#4a515c] dark:text-[#a6adb8] hover:text-[#14171c] dark:hover:text-[#eceef1] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] grid place-items-center transition-colors duration-150 cursor-pointer"
              title="Tutup"
              aria-label="Tutup modal"
            >
              <X className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* Single Unified Toolbar */}
        <div className="flex flex-wrap items-center gap-3.5 px-6 pb-4 bg-white dark:bg-[#1B1B1D] shrink-0">
          {!shiftless && (
            <>
              <span className="text-[13px] text-[#737373] dark:text-[#85858b]">
                Shift PC ini
              </span>
              <div
                ref={shiftTargetRef}
                className="inline-flex items-center gap-1 border border-[#E5E0D8] dark:border-white/[0.1] rounded-[8px] p-0.5 bg-[#F7F5F0] dark:bg-[#141415]"
              >
                <button
                  type="button"
                  onClick={() => handleSetLockedShift(null)}
                  className={`h-7 px-3 rounded-[6px] text-[13px] transition-[background-color,color,transform] duration-100 active:scale-[0.97] cursor-pointer outline-none focus:outline-none ${
                    !activeLockedShift
                      ? 'bg-white dark:bg-[#232325] text-[#171717] dark:text-[#ededed] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                      : 'text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717]'
                  }`}
                >
                  Belum dikunci
                </button>
                {shifts.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => handleSetLockedShift(s.key)}
                    className={`h-7 px-3 rounded-[6px] text-[13px] tabular-nums transition-[background-color,color,transform] duration-100 active:scale-[0.97] cursor-pointer outline-none focus:outline-none ${
                      activeLockedShift === s.key
                        ? 'bg-white dark:bg-[#232325] text-[#EA580C] dark:text-[#FB923C] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                        : 'text-[#525252] dark:text-[#a1a1a6] hover:text-[#171717]'
                    }`}
                  >
                    {s.label.replace(/^Shift\s+/i, '')} {shiftBuckets.get(s.key)?.all.length ?? 0}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleSetLockedShift('all')}
                  className={`h-7 px-3 rounded-[6px] text-[13px] font-medium transition-[background-color,color,transform] duration-100 active:scale-[0.97] cursor-pointer outline-none focus:outline-none ${
                    activeLockedShift === 'all'
                      ? 'bg-[#EA580C] dark:bg-[#F97316] text-white shadow-sm'
                      : 'bg-[#FFF7ED] dark:bg-[#EA580C]/15 text-[#C2410C] dark:text-[#FB923C] hover:bg-[#FFEDD5] dark:hover:bg-[#EA580C]/25'
                  }`}
                >
                  Gabungan
                </button>
              </div>
            </>
          )}

          <div ref={searchTargetRef} className="relative flex-1 min-w-[200px]">
            <Search
              className="w-4 h-4 text-[#7a828e] dark:text-[#79818d] absolute left-[11px] top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.6}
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
              aria-label="Cari nama picker"
              className="w-full h-[34px] pl-[34px] pr-8 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] text-[13px] text-[#14171c] dark:text-[#eceef1] placeholder:text-[#7a828e] outline-none focus:border-[#1f4fd8]"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Hapus pencarian"
                className="w-6 h-6 grid place-items-center rounded text-[#7a828e] hover:text-[#14171c] absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.6} />
              </button>
            )}
          </div>

          {devModeNew && totalExcludedToday > 0 && (
            <button
              type="button"
              onClick={handleRestoreAllExcluded}
              className="h-[34px] px-3 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] hover:bg-[#f5f6f8] dark:hover:bg-[#101317] text-[13px] font-medium text-[#14171c] dark:text-[#eceef1] inline-flex items-center gap-1.5 cursor-pointer tabular-nums"
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Pulihkan semua ({totalExcludedToday})</span>
            </button>
          )}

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
            className="h-[34px] px-3 rounded-[6px] bg-[#14171c] dark:bg-[#eceef1] text-white dark:text-[#16191e] hover:opacity-90 disabled:opacity-35 text-[13px] font-medium inline-flex items-center gap-1.5 transition-opacity cursor-pointer disabled:cursor-not-allowed tabular-nums shrink-0"
          >
            {recommended ? (
              <span>
                Pilih otomatis:{' '}
                <strong className="font-semibold">{recommended.staffName}</strong> ({recommended.assignCount}x, {recommended.shiftLabel})
              </span>
            ) : (
              <span>Tidak ada picker tersedia</span>
            )}
          </button>
        </div>

        {/* Inline Strip: Tambah Picker (otomatis HURUF BESAR) */}
        {showAddPickerForm && (
          <form
            onSubmit={handleAddExtraPicker}
            className="px-6 py-2.5 border-t border-[#e1e4e9] dark:border-[#262b33] bg-[#f5f6f8] dark:bg-[#101317] flex flex-wrap items-center gap-2.5 shrink-0"
          >
            <input
              type="text"
              autoFocus
              value={newPickerName}
              onChange={(e) => {
                setNewPickerName(e.target.value.toUpperCase());
                if (addPickerError) setAddPickerError(null);
              }}
              placeholder="Nama picker baru atau tuker off (otomatis HURUF BESAR)"
              aria-label="Nama picker"
              style={{ textTransform: 'uppercase' }}
              className="flex-1 min-w-[220px] h-[34px] px-3 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] text-[13px] font-medium text-[#14171c] dark:text-[#eceef1] placeholder:text-[#7a828e] placeholder:font-normal outline-none focus:border-[#1f4fd8]"
            />
            {!shiftless && (
              <div className="inline-flex border border-[#cfd4db] dark:border-[#343a44] rounded-[6px] p-0.5 bg-[#f5f6f8] dark:bg-[#101317]">
                {shifts.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setNewPickerShift(s.key)}
                    className={`h-7 px-3 rounded-[4px] text-[13px] transition-colors cursor-pointer ${
                      newPickerShift === s.key
                        ? 'bg-white dark:bg-[#16191e] text-[#14171c] dark:text-[#eceef1] font-medium shadow-[0_0_0_1px_#cfd4db]'
                        : 'text-[#4a515c] dark:text-[#a6adb8]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="submit"
              disabled={addingPicker || !newPickerName.trim()}
              className="h-[34px] px-3 rounded-[6px] bg-[#14171c] dark:bg-[#eceef1] text-white dark:text-[#16191e] text-[13px] font-medium disabled:opacity-35 cursor-pointer"
            >
              {addingPicker ? 'Menyimpan…' : 'Simpan picker'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddPickerForm(false);
                setNewPickerName('');
                setAddPickerError(null);
              }}
              className="h-[34px] px-3 rounded-[6px] border border-[#cfd4db] dark:border-[#343a44] bg-white dark:bg-[#16191e] text-[13px] font-medium text-[#14171c] dark:text-[#eceef1] cursor-pointer"
            >
              Batal
            </button>
            {addPickerError && (
              <span className="text-[12px] text-[#b42318] font-medium">{addPickerError}</span>
            )}
          </form>
        )}

        {/* Peringatan / Error */}
        {data?.error && (
          <div className="mx-6 mb-2 p-2.5 rounded-[6px] bg-[#fdeceb] border border-[#b42318]/25 text-xs text-[#b42318] flex items-start gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
            <span>{data.error}</span>
          </div>
        )}

        {data && !data.error && (!data.claimsTableReady || !data.exclusionsTableReady) && (
          <div className="mx-6 mb-2 p-2.5 rounded-[6px] bg-[#fffbeb] border border-[#fde68a] text-xs text-[#92400e] flex items-start gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
            <span>
              {!data.claimsTableReady
                ? `Tabel ${data.claimsTable} & ${data.exclusionsTable} (${data.branchLabel}) belum lengkap di Supabase VPS.`
                : `Tabel ${data.exclusionsTable} (${data.branchLabel}) belum dibuat di Supabase VPS (pengecualian sementara hanya lokal PC ini).`}{' '}
              Jalankan file <code>{data.sqlFile}</code> di SQL Editor VPS.
            </span>
          </div>
        )}

        {/* Kolom Shift (dinamis per cabang) */}
        <div
          ref={columnsFallbackRef}
          className={`flex-1 min-h-0 grid grid-cols-1 border-t border-[#e1e4e9] dark:border-[#262b33] overflow-y-auto md:overflow-hidden ${
            shiftless ? '' : 'md:grid-cols-2'
          }`}
        >
          {shifts.map((s) => {
            const bucket = shiftBuckets.get(s.key);
            return renderShiftColumn(s.key, s.label, bucket?.filtered ?? [], bucket?.all ?? []);
          })}
        </div>

        {/* Layer Panduan / Tutorial Full-Layar (dipertahankan dari versi sebelumnya) */}
        {showTutorial && (
          <div
            ref={tutorialOverlayRef}
            role="region"
            aria-label="Panduan penggunaan pemilih picker"
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-0 z-[70] flex flex-col justify-end overflow-y-auto bg-[#0f0f10]/75 lg:bg-transparent"
          >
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

            <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pb-4 sm:pb-6 flex flex-col gap-3 mt-auto">
              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${shiftless ? 'lg:grid-cols-4' : 'lg:grid-cols-5'}`}>
                {!shiftless && (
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
                )}

                <div
                  ref={card2Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      {shiftless ? '01' : '02'}
                    </span>
                    <Search className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Pencarian cepat</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    {shiftless
                      ? 'Ketik nama picker untuk menyaring daftar, lalu klik ikon silang untuk menghapus pencarian. Kolom cari selalu kembali kosong saat modal ditutup'
                      : 'Ketik nama picker untuk menyaring kedua shift, lalu klik ikon silang untuk menghapus pencarian. Kolom cari selalu kembali kosong saat modal ditutup'}
                  </p>
                </div>

                <div
                  ref={card3Ref}
                  className="rounded-xl border border-[#171717]/12 dark:border-white/15 bg-white dark:bg-[#19191b] p-4 flex flex-col gap-2 shadow-[0_12px_32px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center gap-2 text-[#171717] dark:text-[#ededed]">
                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium text-white bg-[#171717] dark:text-[#141415] dark:bg-[#ededed] px-1.5 py-0.5 rounded tabular-nums">
                      {shiftless ? '02' : '03'}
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
                      {shiftless ? '03' : '04'}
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
                      {shiftless ? '04' : '05'}
                    </span>
                    <UserCheck className="w-4 h-4 text-[#525252] dark:text-[#a1a1a6]" strokeWidth={1.5} />
                    <span className="text-xs font-medium">Pilih otomatis &amp; rincian</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#525252] dark:text-[#a1a1a6]">
                    Klik Pilih Otomatis untuk mengambil picker giliran paling sedikit (0x · Siap), klik nama langsung untuk memilih, atau klik angka 1x/8x untuk melihat rincian batch
                  </p>
                </div>
              </div>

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
                        ? 'bg-[#F7F5F0] text-[#525252] border border-[#E5E0D8] dark:bg-[#232325] dark:text-[#a1a1a6] dark:border-white/[0.1] cursor-not-allowed'
                        : 'bg-[#EA580C] hover:bg-[#DC4C06] text-white border border-[#EA580C] cursor-pointer shadow-sm'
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
