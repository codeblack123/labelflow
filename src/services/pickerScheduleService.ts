import { vpsScheduleSupabase } from '../vpsScheduleClient';

export type ShiftKey = 'akmal' | 'rian';
export type LockedShift = ShiftKey | 'all' | null;
export type DayColumnKey = 'senin' | 'selasa' | 'rabu' | 'kamis' | 'jumat' | 'sabtu' | 'minggu';

const LOCKED_SHIFT_STORAGE_KEY = 'labelflow_locked_shift';
const EXCLUDED_PICKERS_STORAGE_KEY = 'labelflow_excluded_pickers';

export function getLockedShift(): LockedShift {
  try {
    const raw = localStorage.getItem(LOCKED_SHIFT_STORAGE_KEY);
    if (raw === 'akmal' || raw === 'rian' || raw === 'all') return raw;
    return null;
  } catch {
    return null;
  }
}

export function setLockedShift(shift: LockedShift): void {
  try {
    if (!shift) {
      localStorage.removeItem(LOCKED_SHIFT_STORAGE_KEY);
    } else {
      localStorage.setItem(LOCKED_SHIFT_STORAGE_KEY, shift);
    }
    window.dispatchEvent(new CustomEvent<LockedShift>('lockedshiftchange', { detail: shift }));
  } catch {
    // Ignore storage errors
  }
}

export function getShiftLabel(shift: LockedShift): string {
  if (shift === 'akmal') return 'Shift Akmal';
  if (shift === 'rian') return 'Shift Rian';
  if (shift === 'all') return 'Semua Shift';
  return 'Belum Pilih Shift';
}

export function filterPickersByShift(
  pickers: ActivePickerItem[],
  shiftFilter?: LockedShift
): ActivePickerItem[] {
  if (shiftFilter === 'akmal' || shiftFilter === 'rian') {
    return pickers.filter((p) => p.shiftKey === shiftFilter);
  }
  return pickers;
}

function getExcludedStorageKey(workDate?: string): string {
  const dateStr = workDate || getTodayJakartaInfo().workDate;
  return `${EXCLUDED_PICKERS_STORAGE_KEY}_${dateStr}`;
}

export function getExcludedPickers(workDate?: string): Set<string> {
  try {
    const raw = localStorage.getItem(getExcludedStorageKey(workDate));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed
        .map((n) => String(n ?? '').trim().toUpperCase())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

export function setExcludedPickers(names: Iterable<string>, workDate?: string): Set<string> {
  const normalized = Array.from(
    new Set(
      Array.from(names)
        .map((n) => String(n ?? '').trim().toUpperCase())
        .filter(Boolean)
    )
  ).sort();
  try {
    const key = getExcludedStorageKey(workDate);
    if (normalized.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(normalized));
    }
    window.dispatchEvent(new CustomEvent<string[]>('excludedpickerschange', { detail: normalized }));
  } catch {
    // Ignore storage errors
  }
  return new Set(normalized);
}

export function toggleExcludedPicker(
  staffName: string,
  workDate?: string
): { excluded: boolean; all: Set<string> } {
  const clean = staffName.trim().toUpperCase();
  const current = getExcludedPickers(workDate);
  if (!clean) return { excluded: false, all: current };
  let excluded: boolean;
  if (current.has(clean)) {
    current.delete(clean);
    excluded = false;
  } else {
    current.add(clean);
    excluded = true;
  }
  const all = setExcludedPickers(current, workDate);
  return { excluded, all };
}

export function clearExcludedPickers(workDate?: string): Set<string> {
  return setExcludedPickers([], workDate);
}

export interface TodayJakartaInfo {
  workDate: string; // YYYY-MM-DD
  monthKey: string; // YYYY-MM
  dayCol: DayColumnKey;
  dayLabel: string;
}

export interface ActivePickerItem {
  staffName: string;
  shiftKey: ShiftKey;
  shiftLabel: string;
  assignCount: number;
  lastClaimedBy: string | null;
  lastClaimedAt: string | null;
}

export interface FetchActivePickersResult {
  pickers: ActivePickerItem[];
  today: TodayJakartaInfo;
  claimsTableReady: boolean;
  error?: string;
}

export interface ClaimPickerResult {
  ok: boolean;
  newCount: number;
  currentCount: number;
  claimedBy: string | null;
  errorMessage?: string;
}

const WEEKDAY_MAP: Record<string, { col: DayColumnKey; label: string }> = {
  Mon: { col: 'senin', label: 'Senin' },
  Tue: { col: 'selasa', label: 'Selasa' },
  Wed: { col: 'rabu', label: 'Rabu' },
  Thu: { col: 'kamis', label: 'Kamis' },
  Fri: { col: 'jumat', label: 'Jumat' },
  Sat: { col: 'sabtu', label: 'Sabtu' },
  Sun: { col: 'minggu', label: 'Minggu' },
};

export function getTodayJakartaInfo(): TodayJakartaInfo {
  const now = new Date();
  const workDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

  const monthKey = workDate.slice(0, 7);
  const shortWeekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    weekday: 'short',
  }).format(now);

  const mapped = WEEKDAY_MAP[shortWeekday] ?? { col: 'senin' as DayColumnKey, label: 'Senin' };
  return {
    workDate,
    monthKey,
    dayCol: mapped.col,
    dayLabel: mapped.label,
  };
}

export function getPcIdentifier(customLabel?: string | null): string {
  const cleanCustom = customLabel?.trim();
  const storageKey = 'labelflow_pc_id';
  let pcId = '';
  try {
    pcId = localStorage.getItem(storageKey) || '';
    if (!pcId) {
      pcId = `PC-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      localStorage.setItem(storageKey, pcId);
    }
  } catch {
    pcId = 'PC-WEB';
  }
  return cleanCustom ? `${cleanCustom} (${pcId})` : pcId;
}

export async function fetchActivePickersWithScores(): Promise<FetchActivePickersResult> {
  const today = getTodayJakartaInfo();

  const { data: scheduleRows, error: schedError } = await vpsScheduleSupabase
    .from('leader_off_schedules')
    .select(`shift_key, staff_name, ${today.dayCol}`)
    .eq('tab_key', 'picker')
    .eq('month_key', today.monthKey);

  if (schedError) {
    return {
      pickers: [],
      today,
      claimsTableReady: false,
      error: `Gagal memuat jadwal picker dari VPS: ${schedError.message}`,
    };
  }

  let claimsTableReady = true;
  const claimMap = new Map<string, { assignCount: number; lastClaimedBy: string | null; lastClaimedAt: string | null }>();

  const { data: claimRows, error: claimError } = await vpsScheduleSupabase
    .from('picker_daily_claims')
    .select('shift_key, staff_name, assign_count, last_claimed_by, last_claimed_at')
    .eq('work_date', today.workDate);

  if (claimError) {
    claimsTableReady = false;
  } else if (claimRows) {
    for (const row of claimRows) {
      const key = `${String(row.shift_key).toLowerCase()}::${String(row.staff_name).trim().toUpperCase()}`;
      claimMap.set(key, {
        assignCount: Number(row.assign_count ?? 0),
        lastClaimedBy: row.last_claimed_by ?? null,
        lastClaimedAt: row.last_claimed_at ?? null,
      });
    }
  }

  const activePickers: ActivePickerItem[] = [];
  for (const row of (scheduleRows || []) as Array<Record<string, unknown>>) {
    const dayStatus = String(row[today.dayCol] ?? '').trim().toUpperCase();
    if (dayStatus !== 'MASUK') continue;

    const shiftRaw = String(row.shift_key ?? '').trim().toLowerCase();
    const shiftKey: ShiftKey = shiftRaw === 'rian' ? 'rian' : 'akmal';
    const staffName = String(row.staff_name ?? '').trim().toUpperCase();
    if (!staffName) continue;

    const claim = claimMap.get(`${shiftKey}::${staffName}`);
    activePickers.push({
      staffName,
      shiftKey,
      shiftLabel: shiftKey === 'akmal' ? 'Shift Akmal' : 'Shift Rian',
      assignCount: claim?.assignCount ?? 0,
      lastClaimedBy: claim?.lastClaimedBy ?? null,
      lastClaimedAt: claim?.lastClaimedAt ?? null,
    });
  }

  activePickers.sort((a, b) => {
    if (a.assignCount !== b.assignCount) return a.assignCount - b.assignCount;
    return a.staffName.localeCompare(b.staffName);
  });

  return {
    pickers: activePickers,
    today,
    claimsTableReady,
  };
}

export function getLeastAssignedPicker(
  pickers: ActivePickerItem[],
  excludeNames?: Set<string>,
  shiftFilter?: LockedShift
): ActivePickerItem | null {
  const persistedExcluded = getExcludedPickers();
  const scoped = filterPickersByShift(pickers, shiftFilter);
  const sorted = [...scoped].sort((a, b) => {
    if (a.assignCount !== b.assignCount) return a.assignCount - b.assignCount;
    return a.staffName.localeCompare(b.staffName);
  });
  for (const p of sorted) {
    if (persistedExcluded.has(p.staffName)) continue;
    if (excludeNames && excludeNames.has(p.staffName)) continue;
    return p;
  }
  return null;
}

export async function claimPickerSlot(
  shiftKey: ShiftKey,
  staffName: string,
  expectedCount: number,
  claimedBy?: string | null
): Promise<ClaimPickerResult> {
  const today = getTodayJakartaInfo();
  const cleanName = staffName.trim().toUpperCase();
  const pcLabel = getPcIdentifier(claimedBy);

  const { data, error } = await vpsScheduleSupabase.rpc('claim_picker_slot', {
    p_work_date: today.workDate,
    p_shift_key: shiftKey,
    p_staff_name: cleanName,
    p_claimed_by: pcLabel,
    p_expected_count: expectedCount,
  });

  if (error) {
    return {
      ok: false,
      newCount: expectedCount,
      currentCount: expectedCount,
      claimedBy: null,
      errorMessage: `Gagal memverifikasi picker ke server: ${error.message}`,
    };
  }

  const res = (data || {}) as {
    ok?: boolean;
    new_count?: number;
    current_count?: number;
    claimed_by?: string | null;
  };

  if (!res.ok) {
    const currentCount = Number(res.current_count ?? expectedCount);
    const by = res.claimed_by || 'admin/PC lain';
    return {
      ok: false,
      newCount: currentCount,
      currentCount,
      claimedBy: by,
      errorMessage: `Picker "${cleanName}" baru saja dipilih oleh ${by} (skor sekarang ${currentCount}x). Daftar picker telah diperbarui, silakan pilih picker lain.`,
    };
  }

  const newCount = Number(res.new_count ?? expectedCount + 1);
  return {
    ok: true,
    newCount,
    currentCount: newCount,
    claimedBy: res.claimed_by ?? pcLabel,
  };
}

export function subscribePickerUpdates(onUpdate: () => void): () => void {
  const today = getTodayJakartaInfo();
  const channelName = `picker-realtime-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const channel = vpsScheduleSupabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'leader_off_schedules',
        filter: `tab_key=eq.picker`,
      },
      () => onUpdate()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'picker_daily_claims',
        filter: `work_date=eq.${today.workDate}`,
      },
      () => onUpdate()
    )
    .subscribe();

  return () => {
    vpsScheduleSupabase.removeChannel(channel);
  };
}
