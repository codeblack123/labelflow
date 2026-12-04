import { vpsScheduleSupabase } from '../vpsScheduleClient';
import { supabase } from '../supabaseClient';
import { clearPickerClaimLogs } from './pickerClaimLogService';

const PICKER_EXTRA_KEY_PREFIX = 'picker_extra:';
const PICKER_EXTRA_BROADCAST_TOPIC = 'labelflow-picker-extra-broadcast';
const PICKER_EXTRA_EVENT = 'labelflow-picker-extra-change';

export type ShiftKey = 'akmal' | 'rian';
export type LockedShift = ShiftKey | 'all' | null;
export type DayColumnKey = 'senin' | 'selasa' | 'rabu' | 'kamis' | 'jumat' | 'sabtu' | 'minggu';

const LOCKED_SHIFT_STORAGE_KEY = 'labelflow_locked_shift';
const EXCLUDED_PICKERS_STORAGE_KEY = 'labelflow_excluded_pickers';

export function getLockedShift(): LockedShift {
  try {
    const raw = localStorage.getItem(LOCKED_SHIFT_STORAGE_KEY);
    if (!raw) return null;
    const todayWib = getTodayJakartaInfo().workDate;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { shift?: unknown; workDate?: unknown };
      if (
        parsed.workDate === todayWib &&
        (parsed.shift === 'akmal' || parsed.shift === 'rian' || parsed.shift === 'all')
      ) {
        return parsed.shift;
      }
      localStorage.removeItem(LOCKED_SHIFT_STORAGE_KEY);
      return null;
    }
    // Reset format lama yang belum terikat tanggal WIB
    localStorage.removeItem(LOCKED_SHIFT_STORAGE_KEY);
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
      const todayWib = getTodayJakartaInfo().workDate;
      localStorage.setItem(
        LOCKED_SHIFT_STORAGE_KEY,
        JSON.stringify({ shift, workDate: todayWib })
      );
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

let latestDbExcluded: { workDate: string; names: Set<string>; ready: boolean } | null = null;

function getExcludedStorageKey(workDate?: string): string {
  const dateStr = workDate || getTodayJakartaInfo().workDate;
  return `${EXCLUDED_PICKERS_STORAGE_KEY}_${dateStr}`;
}

function getLocalExcludedPickers(workDate?: string): Set<string> {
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

function writeLocalExcludedPickers(names: Iterable<string>, workDate?: string): Set<string> {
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
  } catch {
    // Ignore storage errors
  }
  return new Set(normalized);
}

function emitExcludedChange(names: Iterable<string>) {
  try {
    const normalized = Array.from(
      new Set(
        Array.from(names)
          .map((n) => String(n ?? '').trim().toUpperCase())
          .filter(Boolean)
      )
    ).sort();
    window.dispatchEvent(new CustomEvent<string[]>('excludedpickerschange', { detail: normalized }));
  } catch {
    // Ignore dispatch errors
  }
}

export function getExcludedPickers(workDate?: string): Set<string> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  if (latestDbExcluded && latestDbExcluded.ready && latestDbExcluded.workDate === targetDate) {
    return new Set(latestDbExcluded.names);
  }
  return getLocalExcludedPickers(targetDate);
}

export async function toggleExcludedPicker(
  staffName: string,
  shiftKey?: ShiftKey | null,
  excludedByLabel?: string | null,
  workDate?: string
): Promise<{ excluded: boolean; all: Set<string>; tableReady: boolean }> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  const clean = staffName.trim().toUpperCase();
  const current = getExcludedPickers(targetDate);
  if (!clean) {
    return { excluded: false, all: current, tableReady: latestDbExcluded?.ready ?? true };
  }

  const shouldExclude = !current.has(clean);
  if (shouldExclude) {
    current.add(clean);
  } else {
    current.delete(clean);
  }

  let tableReady = true;
  if (shouldExclude) {
    const { error } = await vpsScheduleSupabase
      .from('picker_daily_exclusions')
      .upsert(
        {
          work_date: targetDate,
          shift_key: shiftKey ?? null,
          staff_name: clean,
          excluded_by: getPcIdentifier(excludedByLabel),
          excluded_at: new Date().toISOString(),
        },
        { onConflict: 'work_date,staff_name' }
      );
    if (error) {
      tableReady = false;
      console.warn('[PICKER EXCLUSION] DB upsert fallback to local:', error.message);
    }
  } else {
    const { error } = await vpsScheduleSupabase
      .from('picker_daily_exclusions')
      .delete()
      .eq('work_date', targetDate)
      .eq('staff_name', clean);
    if (error) {
      tableReady = false;
      console.warn('[PICKER EXCLUSION] DB delete fallback to local:', error.message);
    }
  }

  if (tableReady) {
    latestDbExcluded = { workDate: targetDate, names: new Set(current), ready: true };
  }
  const saved = writeLocalExcludedPickers(current, targetDate);
  emitExcludedChange(saved);
  return { excluded: shouldExclude, all: saved, tableReady };
}

export async function clearExcludedPickers(
  workDate?: string
): Promise<{ all: Set<string>; tableReady: boolean }> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  let tableReady = true;
  const { error } = await vpsScheduleSupabase
    .from('picker_daily_exclusions')
    .delete()
    .eq('work_date', targetDate);

  if (error) {
    tableReady = false;
    console.warn('[PICKER EXCLUSION] DB clear fallback to local:', error.message);
  } else {
    latestDbExcluded = { workDate: targetDate, names: new Set(), ready: true };
  }

  const saved = writeLocalExcludedPickers([], targetDate);
  emitExcludedChange(saved);
  return { all: saved, tableReady };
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
  isExtra?: boolean;
}

export interface ExcludedPickerMeta {
  excludedBy: string | null;
  excludedAt: string | null;
}

export interface FetchActivePickersResult {
  pickers: ActivePickerItem[];
  today: TodayJakartaInfo;
  claimsTableReady: boolean;
  exclusionsTableReady: boolean;
  excludedNames: Set<string>;
  excludedMeta: Record<string, ExcludedPickerMeta>;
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
      exclusionsTableReady: false,
      excludedNames: getLocalExcludedPickers(today.workDate),
      excludedMeta: {},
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

  let exclusionsTableReady = true;
  const excludedNames = new Set<string>();
  const excludedMeta: Record<string, ExcludedPickerMeta> = {};

  const { data: exclRows, error: exclError } = await vpsScheduleSupabase
    .from('picker_daily_exclusions')
    .select('staff_name, excluded_by, excluded_at')
    .eq('work_date', today.workDate);

  if (exclError) {
    exclusionsTableReady = false;
    latestDbExcluded = { workDate: today.workDate, names: getLocalExcludedPickers(today.workDate), ready: false };
    getLocalExcludedPickers(today.workDate).forEach((name) => excludedNames.add(name));
  } else if (exclRows) {
    for (const row of exclRows) {
      const cleanName = String(row.staff_name ?? '').trim().toUpperCase();
      if (!cleanName) continue;
      excludedNames.add(cleanName);
      excludedMeta[cleanName] = {
        excludedBy: row.excluded_by ?? null,
        excludedAt: row.excluded_at ?? null,
      };
    }
    latestDbExcluded = { workDate: today.workDate, names: new Set(excludedNames), ready: true };
    writeLocalExcludedPickers(excludedNames, today.workDate);
  }

  const activePickers: ActivePickerItem[] = [];
  const activeKeySet = new Set<string>();
  for (const row of (scheduleRows || []) as Array<Record<string, unknown>>) {
    const dayStatus = String(row[today.dayCol] ?? '').trim().toUpperCase();
    if (dayStatus !== 'MASUK') continue;

    const shiftRaw = String(row.shift_key ?? '').trim().toLowerCase();
    const shiftKey: ShiftKey = shiftRaw === 'rian' ? 'rian' : 'akmal';
    const staffName = String(row.staff_name ?? '').trim().toUpperCase();
    if (!staffName) continue;

    const claim = claimMap.get(`${shiftKey}::${staffName}`);
    activeKeySet.add(`${shiftKey}::${staffName}`);
    activePickers.push({
      staffName,
      shiftKey,
      shiftLabel: shiftKey === 'akmal' ? 'Shift Akmal' : 'Shift Rian',
      assignCount: claim?.assignCount ?? 0,
      lastClaimedBy: claim?.lastClaimedBy ?? null,
      lastClaimedAt: claim?.lastClaimedAt ?? null,
    });
  }

  // Gabungkan picker tambahan harian (picker baru / tuker off) dari app_settings
  try {
    const { data: extraRows } = await supabase
      .from('app_settings')
      .select('key, value')
      .like('key', `${PICKER_EXTRA_KEY_PREFIX}${today.workDate}:%`);
    if (Array.isArray(extraRows)) {
      for (const row of extraRows) {
        if (!row?.value) continue;
        try {
          const parsed =
            typeof row.value === 'string'
              ? (JSON.parse(row.value) as { shiftKey?: unknown; staffName?: unknown })
              : (row.value as { shiftKey?: unknown; staffName?: unknown });
          const shiftKey: ShiftKey = parsed.shiftKey === 'rian' ? 'rian' : 'akmal';
          const staffName = String(parsed.staffName ?? '').trim().toUpperCase();
          if (!staffName || activeKeySet.has(`${shiftKey}::${staffName}`)) continue;
          activeKeySet.add(`${shiftKey}::${staffName}`);
          const claim = claimMap.get(`${shiftKey}::${staffName}`);
          activePickers.push({
            staffName,
            shiftKey,
            shiftLabel: shiftKey === 'akmal' ? 'Shift Akmal' : 'Shift Rian',
            assignCount: claim?.assignCount ?? 0,
            lastClaimedBy: claim?.lastClaimedBy ?? null,
            lastClaimedAt: claim?.lastClaimedAt ?? null,
            isExtra: true,
          });
        } catch {
          // Ignore malformed extra picker row
        }
      }
    }
  } catch {
    // Non-blocking fallback
  }

  activePickers.sort((a, b) => {
    if (a.assignCount !== b.assignCount) return a.assignCount - b.assignCount;
    return a.staffName.localeCompare(b.staffName);
  });

  return {
    pickers: activePickers,
    today,
    claimsTableReady,
    exclusionsTableReady,
    excludedNames,
    excludedMeta,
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

export async function resetShiftClaimCounts(
  shiftKey?: ShiftKey | 'all',
  workDate?: string,
  staffName?: string
): Promise<{ ok: boolean; error?: string }> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  let query = vpsScheduleSupabase
    .from('picker_daily_claims')
    .update({
      assign_count: 0,
      last_claimed_by: null,
      last_claimed_at: null,
    })
    .eq('work_date', targetDate);

  if (shiftKey === 'akmal' || shiftKey === 'rian') {
    query = query.eq('shift_key', shiftKey);
  }
  if (staffName) {
    query = query.eq('staff_name', staffName.trim().toUpperCase());
  }

  const { error } = await query;
  if (error) {
    return { ok: false, error: `Gagal mereset skor picker: ${error.message}` };
  }
  void clearPickerClaimLogs(targetDate, shiftKey, staffName);
  return { ok: true };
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

export async function addExtraPickerForToday(
  shiftKey: ShiftKey,
  staffName: string,
  addedBy?: string | null
): Promise<{ ok: boolean; picker?: ActivePickerItem; error?: string }> {
  const cleanName = staffName.trim().toUpperCase();
  if (!cleanName) {
    return { ok: false, error: 'Nama picker wajib diisi' };
  }
  const today = getTodayJakartaInfo();
  const key = `${PICKER_EXTRA_KEY_PREFIX}${today.workDate}:${shiftKey}:${cleanName}`;
  const payload = {
    workDate: today.workDate,
    shiftKey,
    staffName: cleanName,
    addedBy: getPcIdentifier(addedBy),
    addedAt: new Date().toISOString(),
  };

  try {
    const { error } = await supabase.from('app_settings').upsert(
      {
        key,
        value: JSON.stringify(payload),
        description: `Picker tambahan harian (${shiftKey}) ${cleanName} tanggal ${today.workDate}`,
      },
      { onConflict: 'key' }
    );
    if (error) {
      return { ok: false, error: `Gagal menyimpan picker tambahan: ${error.message}` };
    }

    // Jika nama tersebut sebelumnya masuk pengecualian hari ini, pulihkan otomatis
    try {
      await vpsScheduleSupabase
        .from('picker_daily_exclusions')
        .delete()
        .eq('work_date', today.workDate)
        .eq('staff_name', cleanName);
    } catch {
      // Ignore if exclusions table not ready
    }

    window.dispatchEvent(new CustomEvent(PICKER_EXTRA_EVENT, { detail: payload }));
    const ch = supabase.channel(PICKER_EXTRA_BROADCAST_TOPIC);
    void ch.send({ type: 'broadcast', event: 'extra-updated', payload }).catch(() => {});

    return {
      ok: true,
      picker: {
        staffName: cleanName,
        shiftKey,
        shiftLabel: shiftKey === 'akmal' ? 'Shift Akmal' : 'Shift Rian',
        assignCount: 0,
        lastClaimedBy: null,
        lastClaimedAt: null,
        isExtra: true,
      },
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menambah picker' };
  }
}

export function subscribePickerUpdates(onUpdate: () => void): () => void {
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
      },
      () => onUpdate()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'picker_daily_exclusions',
      },
      () => onUpdate()
    )
    .subscribe();

  const onLocalExtra = () => onUpdate();
  window.addEventListener(PICKER_EXTRA_EVENT, onLocalExtra);

  const extraChannel = supabase
    .channel(PICKER_EXTRA_BROADCAST_TOPIC)
    .on('broadcast', { event: 'extra-updated' }, () => onUpdate())
    .subscribe();

  return () => {
    window.removeEventListener(PICKER_EXTRA_EVENT, onLocalExtra);
    vpsScheduleSupabase.removeChannel(channel);
    void supabase.removeChannel(extraChannel);
  };
}
