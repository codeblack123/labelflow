import { vpsScheduleSupabase } from '../vpsScheduleClient';
import { supabase } from '../supabaseClient';
import { clearPickerClaimLogs } from './pickerClaimLogService';

const PICKER_EXTRA_BROADCAST_TOPIC = 'labelflow-picker-extra-broadcast';
const PICKER_EXTRA_EVENT = 'labelflow-picker-extra-change';

export type ShiftKey = string; // divalidasi terhadap daftar shift cabang aktif
export type LockedShift = ShiftKey | 'all' | null;
export type DayColumnKey = 'senin' | 'selasa' | 'rabu' | 'kamis' | 'jumat' | 'sabtu' | 'minggu';

/**
 * Cabang jadwal picker.
 * - jakarta  : tabel lama (leader_off_schedules + picker_daily_claims/exclusions)
 * - surabaya : tabel khusus kalindosby_* agar jadwal picker Surabaya TIDAK memakai
 *              / menimpa jadwal picker Jakarta.
 */
export type PickerBranchKey = 'jakarta' | 'surabaya';

export interface PickerShiftDef {
  key: string;         // nilai shift_key di DB, mis. 'akmal' atau 'surabaya'
  label: string;       // label tampil, mis. 'Shift Akmal'; '' bila label disembunyikan
  color: string;       // hex untuk dot/aksen
  hideLabel?: boolean; // true = jangan tampilkan judul shift di UI (Surabaya)
}

export interface PickerBranchScope {
  key: PickerBranchKey;
  label: string;
  shortLabel: string;
  scheduleTable: string;
  claimsTable: string;
  exclusionsTable: string;
  claimRpc: string;
  extraKeyPrefix: string;
  logKeyPrefix: string;
  storageSuffix: string;
  sqlFile: string;
  shifts: PickerShiftDef[];
}

const PICKER_BRANCH_SCOPES: Record<PickerBranchKey, PickerBranchScope> = {
  jakarta: {
    key: 'jakarta',
    label: 'Gudang Jakarta',
    shortLabel: 'Jakarta',
    scheduleTable: 'leader_off_schedules',
    claimsTable: 'picker_daily_claims',
    exclusionsTable: 'picker_daily_exclusions',
    claimRpc: 'claim_picker_slot',
    extraKeyPrefix: 'picker_extra:',
    logKeyPrefix: 'picker_log:',
    storageSuffix: '',
    sqlFile: 'create_picker_daily_claims_table.sql',
    shifts: [
      { key: 'akmal', label: 'Shift Akmal', color: '#EA580C' },
      { key: 'rian', label: 'Shift Rian', color: '#737373' },
    ],
  },
  surabaya: {
    key: 'surabaya',
    label: 'Gudang Surabaya',
    shortLabel: 'Surabaya',
    scheduleTable: 'kalindosby_leader_off_schedules',
    claimsTable: 'kalindosby_picker_daily_claims',
    exclusionsTable: 'kalindosby_picker_daily_exclusions',
    claimRpc: 'kalindosby_claim_picker_slot',
    extraKeyPrefix: 'picker_extra_kalindosby:',
    logKeyPrefix: 'picker_log_kalindosby:',
    storageSuffix: '_kalindosby',
    sqlFile: 'setup_kalindosby_picker_schedule.sql',
    // Toko baru, belum ada sistem shift. Satu bucket, label disembunyikan.
    shifts: [
      { key: 'surabaya', label: '', color: '#0EA5E9', hideLabel: true },
    ],
  },
};

const PICKER_BRANCH_STORAGE_KEY = 'labelflow_picker_branch_v1';
const WAREHOUSE_BRANCH_MAP_KEY = 'labelflow_warehouse_branch_map_v1';
export const PICKER_BRANCH_EVENT = 'labelflow-picker-branch-change';

export interface PickerBranchContextInput {
  warehouseId?: string | null;
  warehouseName?: string | null;
  user?: {
    username?: string;
    parent_account?: string | null;
    tenant_id?: string | null;
    email?: string | null;
  } | null;
}

interface CachedPickerBranchContext {
  key: PickerBranchKey;
  warehouseId: string | null;
  warehouseName: string | null;
}

const LOCKED_SHIFT_STORAGE_KEY = 'labelflow_locked_shift';
const EXCLUDED_PICKERS_STORAGE_KEY = 'labelflow_excluded_pickers';

function getBranchStorageKey(base: string): string {
  return `${base}${getPickerBranchScope().storageSuffix}`;
}

let cachedPickerBranchContext: CachedPickerBranchContext | null | undefined;

function detectBranchFromWarehouseName(name?: string | null): PickerBranchKey | null {
  const text = String(name ?? '').toLowerCase();
  if (!text) return null;
  if (text.includes('surabaya') || text.includes('sby')) return 'surabaya';
  if (text.includes('jakarta') || text.includes('jkt')) return 'jakarta';
  return null;
}

function detectBranchFromText(raw?: string | null): PickerBranchKey | null {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text) return null;
  if (text.includes('kalindosby') || text.includes('surabaya') || text.includes('sby')) return 'surabaya';
  if (text.includes('kalinjkt') || text.includes('jakarta') || text.includes('jkt')) return 'jakarta';
  return null;
}

function readStoredSessionHints(): string {
  try {
    const raw = localStorage.getItem('user_session');
    if (!raw) return '';
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return [parsed?.username, parsed?.parent_account, parsed?.tenant_id, parsed?.email]
      .filter(Boolean)
      .map((value) => String(value))
      .join(' ');
  } catch {
    return '';
  }
}

function readPickerBranchContextStore(): CachedPickerBranchContext | null {
  if (cachedPickerBranchContext !== undefined) return cachedPickerBranchContext;
  let fromStore: CachedPickerBranchContext | null = null;
  try {
    const raw = localStorage.getItem(PICKER_BRANCH_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CachedPickerBranchContext>;
      const key = parsed?.key === 'surabaya' || parsed?.key === 'jakarta' ? parsed.key : null;
      if (key) {
        fromStore = {
          key,
          warehouseId: parsed.warehouseId ?? null,
          warehouseName: parsed.warehouseName ?? null,
        };
      }
    }
  } catch {
    fromStore = null;
  }
  cachedPickerBranchContext = fromStore;
  return fromStore;
}

function storePickerBranchContext(next: CachedPickerBranchContext): void {
  cachedPickerBranchContext = next;
  try {
    localStorage.setItem(PICKER_BRANCH_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

function readWarehouseBranchMap(): Record<string, PickerBranchKey> {
  try {
    const raw = localStorage.getItem(WAREHOUSE_BRANCH_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result: Record<string, PickerBranchKey> = {};
    Object.entries(parsed || {}).forEach(([warehouseId, value]) => {
      if (value === 'jakarta' || value === 'surabaya') result[warehouseId] = value;
    });
    return result;
  } catch {
    return {};
  }
}

/** Simpan pemetaan gudang → cabang agar render pertama setelah reload tetap tepat. */
function rememberWarehouseBranch(warehouseId: string | null, key: PickerBranchKey): void {
  if (!warehouseId) return;
  try {
    const map = readWarehouseBranchMap();
    if (map[warehouseId] === key) return;
    map[warehouseId] = key;
    localStorage.setItem(WAREHOUSE_BRANCH_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

function readActiveWarehouseIdFromStorage(): string | null {
  try {
    return localStorage.getItem('active_gudang_id');
  } catch {
    return null;
  }
}

function resolvePickerBranchContext(input?: PickerBranchContextInput): CachedPickerBranchContext {
  const stored = readPickerBranchContextStore();
  // Saat gudang belum termuat (warehouseId null), pertahankan konteks gudang terakhir
  // agar cabang tidak berkedip ke default sebelum daftar gudang siap.
  const warehouseId = input?.warehouseId ?? stored?.warehouseId ?? readActiveWarehouseIdFromStorage();
  const warehouseName = input?.warehouseName ?? stored?.warehouseName ?? null;

  // 1. Nama gudang aktif adalah petunjuk paling kuat ("Gudang Surabaya" / "Gudang Jakarta")
  const nameBranch = detectBranchFromWarehouseName(warehouseName);
  if (nameBranch) return { key: nameBranch, warehouseId, warehouseName };

  // 2. Identitas akun (kalindosby / kalindojkt / tenant_id)
  const hints = input?.user
    ? [input.user.username, input.user.parent_account, input.user.tenant_id, input.user.email]
        .filter(Boolean)
        .map((value) => String(value))
        .join(' ')
    : readStoredSessionHints();
  const hintBranch = detectBranchFromText(hints);
  if (hintBranch) return { key: hintBranch, warehouseId, warehouseName };

  // 2b. Peta gudang → cabang yang sudah dipelajari (menjaga render pertama setelah reload)
  const mapWarehouseId = warehouseId ?? readActiveWarehouseIdFromStorage();
  const mappedBranch = mapWarehouseId ? readWarehouseBranchMap()[mapWarehouseId] : undefined;
  if (mappedBranch) return { key: mappedBranch, warehouseId, warehouseName };

  // 3. Gudang berpindah tanpa petunjuk yang jelas → jangan bawa cabang gudang sebelumnya
  if (stored && warehouseId && stored.warehouseId && stored.warehouseId !== warehouseId) {
    return { key: 'jakarta', warehouseId, warehouseName };
  }

  return stored ?? { key: 'jakarta', warehouseId, warehouseName };
}

/** Scope tabel Supabase VPS yang dipakai untuk cabang jadwal picker saat ini. */
export function getPickerBranchScope(): PickerBranchScope {
  return PICKER_BRANCH_SCOPES[resolvePickerBranchContext().key];
}

export function getPickerBranchKey(): PickerBranchKey {
  return resolvePickerBranchContext().key;
}

export function getPickerBranchLabel(): string {
  return getPickerBranchScope().label;
}

/**
 * Scope cabang yang sesuai dengan key app_settings tertentu.
 * Dipakai saat menghapus log batch lama: log Jakarta tetap memakai tabel Jakarta,
 * log Surabaya memakai tabel kalindosby_* walaupun gudang aktif berbeda.
 */
export function getPickerBranchScopeByLogKey(logKey: string): PickerBranchScope {
  const key = String(logKey ?? '');
  const branchKeys = Object.keys(PICKER_BRANCH_SCOPES) as PickerBranchKey[];
  const matched = branchKeys.find((branchKey) =>
    key.startsWith(PICKER_BRANCH_SCOPES[branchKey].logKeyPrefix)
  );
  return PICKER_BRANCH_SCOPES[matched ?? getPickerBranchKey()];
}

let lastAppliedBranchSignature: string | null = null;

/**
 * Dipanggil dari App setiap render (idempotent) agar seluruh service picker
 * otomatis memakai jadwal gudang yang sedang aktif.
 */
export function applyPickerBranchContext(input: PickerBranchContextInput): PickerBranchKey {
  const next = resolvePickerBranchContext(input);
  const signature = `${next.key}|${next.warehouseId ?? ''}|${next.warehouseName ?? ''}`;
  if (signature === lastAppliedBranchSignature) return next.key;

  // Bandingkan dengan cabang yang tersimpan (bukan hasil resolve ulang), agar perpindahan
  // gudang tetap memicu event walau peta gudang→cabang sudah pernah dipelajari.
  const previousKey = readPickerBranchContextStore()?.key ?? 'jakarta';
  lastAppliedBranchSignature = signature;
  storePickerBranchContext(next);
  rememberWarehouseBranch(next.warehouseId, next.key);

  if (previousKey !== next.key) {
    try {
      window.dispatchEvent(new CustomEvent<PickerBranchKey>(PICKER_BRANCH_EVENT, { detail: next.key }));
    } catch {
      // Ignore dispatch errors
    }
  }
  return next.key;
}

export function subscribePickerBranchChange(
  onChange: (key: PickerBranchKey) => void
): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<PickerBranchKey>).detail ?? getPickerBranchKey();
    onChange(detail);
  };
  window.addEventListener(PICKER_BRANCH_EVENT, handler);
  return () => window.removeEventListener(PICKER_BRANCH_EVENT, handler);
}

export function getLockedShift(): LockedShift {
  const storageKey = getBranchStorageKey(LOCKED_SHIFT_STORAGE_KEY);
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const todayWib = getTodayJakartaInfo().workDate;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { shift?: unknown; workDate?: unknown };
      if (
        parsed.workDate === todayWib &&
        (parsed.shift === 'all' ||
          (typeof parsed.shift === 'string' && isValidShiftKey(parsed.shift)))
      ) {
        return parsed.shift as LockedShift;
      }
      localStorage.removeItem(storageKey);
      return null;
    }
    // Reset format lama yang belum terikat tanggal WIB
    localStorage.removeItem(storageKey);
    return null;
  } catch {
    return null;
  }
}

export function setLockedShift(shift: LockedShift): void {
  const storageKey = getBranchStorageKey(LOCKED_SHIFT_STORAGE_KEY);
  try {
    if (!shift) {
      localStorage.removeItem(storageKey);
    } else {
      const todayWib = getTodayJakartaInfo().workDate;
      localStorage.setItem(
        storageKey,
        JSON.stringify({ shift, workDate: todayWib })
      );
    }
    window.dispatchEvent(new CustomEvent<LockedShift>('lockedshiftchange', { detail: shift }));
  } catch {
    // Ignore storage errors
  }
}

export function getBranchShifts(): PickerShiftDef[] {
  return getPickerBranchScope().shifts;
}

export function getShiftLabelForBranch(shiftKey: string): string {
  const def = getPickerBranchScope().shifts.find((s) => s.key === shiftKey);
  return def?.label ?? shiftKey;
}

export function isValidShiftKey(shiftKey: string): boolean {
  return getPickerBranchScope().shifts.some((s) => s.key === shiftKey);
}

/**
 * Petakan shift_key apa pun ke shift yang sah untuk cabang aktif.
 * Baris lama Surabaya masih menyimpan 'akmal'/'rian'; tanpa ini picker tersebut
 * muncul sebagai bucket hantu di luar daftar shift cabang.
 */
export function coerceShiftKey(raw?: string | null): ShiftKey {
  const shifts = getPickerBranchScope().shifts;
  const fallback = shifts[0]?.key ?? 'akmal';
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean) return fallback;
  if (shifts.some((s) => s.key === clean)) return clean;
  return fallback;
}

// true bila cabang aktif tidak memakai konsep shift (mis. Surabaya)
export function isShiftlessBranch(): boolean {
  const shifts = getPickerBranchScope().shifts;
  return shifts.length === 1 && shifts[0].hideLabel === true;
}

export function getShiftLabel(shift: LockedShift): string {
  if (shift === 'all') return 'Semua Shift';
  if (shift && isValidShiftKey(shift)) {
    if (isShiftlessBranch()) return '';
    return getShiftLabelForBranch(shift);
  }
  return 'Belum Pilih Shift';
}

export function filterPickersByShift(
  pickers: ActivePickerItem[],
  shiftFilter?: LockedShift
): ActivePickerItem[] {
  if (shiftFilter && shiftFilter !== 'all' && isValidShiftKey(shiftFilter)) {
    return pickers.filter((p) => p.shiftKey === shiftFilter);
  }
  return pickers;
}

let latestDbExcluded: {
  workDate: string;
  branchKey: PickerBranchKey;
  names: Set<string>;
  ready: boolean;
} | null = null;

function getExcludedStorageKey(workDate?: string): string {
  const dateStr = workDate || getTodayJakartaInfo().workDate;
  return `${EXCLUDED_PICKERS_STORAGE_KEY}${getPickerBranchScope().storageSuffix}_${dateStr}`;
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
  const branchKey = getPickerBranchKey();
  if (
    latestDbExcluded &&
    latestDbExcluded.ready &&
    latestDbExcluded.workDate === targetDate &&
    latestDbExcluded.branchKey === branchKey
  ) {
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
  const scope = getPickerBranchScope();
  if (shouldExclude) {
    const { error } = await vpsScheduleSupabase
      .from(scope.exclusionsTable)
      .upsert(
        {
          work_date: targetDate,
          shift_key: shiftKey ? coerceShiftKey(shiftKey) : null,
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
      .from(scope.exclusionsTable)
      .delete()
      .eq('work_date', targetDate)
      .eq('staff_name', clean);
    if (error) {
      tableReady = false;
      console.warn('[PICKER EXCLUSION] DB delete fallback to local:', error.message);
    }
  }

  if (tableReady) {
    latestDbExcluded = {
      workDate: targetDate,
      branchKey: scope.key,
      names: new Set(current),
      ready: true,
    };
  }
  const saved = writeLocalExcludedPickers(current, targetDate);
  emitExcludedChange(saved);
  return { excluded: shouldExclude, all: saved, tableReady };
}

export async function clearExcludedPickers(
  workDate?: string
): Promise<{ all: Set<string>; tableReady: boolean }> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  const scope = getPickerBranchScope();
  let tableReady = true;
  const { error } = await vpsScheduleSupabase
    .from(scope.exclusionsTable)
    .delete()
    .eq('work_date', targetDate);

  if (error) {
    tableReady = false;
    console.warn('[PICKER EXCLUSION] DB clear fallback to local:', error.message);
  } else {
    latestDbExcluded = {
      workDate: targetDate,
      branchKey: scope.key,
      names: new Set(),
      ready: true,
    };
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
  branchKey: PickerBranchKey;
  branchLabel: string;
  scheduleTable: string;
  claimsTable: string;
  exclusionsTable: string;
  sqlFile: string;
  error?: string;
}

interface SupabaseErrorLike {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

function isMissingTableError(error: SupabaseErrorLike | null): boolean {
  if (!error) return false;
  const code = String(error.code ?? '').toUpperCase();
  const message = `${error.message ?? ''} ${error.details ?? ''}`.toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    message.includes('does not exist') ||
    message.includes('could not find the table') ||
    message.includes('relation') ||
    message.includes('schema cache')
  );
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

function buildJakartaInfo(workDate: string): TodayJakartaInfo {
  const monthKey = workDate.slice(0, 7);
  const parsed = new Date(`${workDate}T00:00:00Z`);
  const shortWeekday = Number.isNaN(parsed.getTime())
    ? 'Mon'
    : new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Jakarta',
        weekday: 'short',
      }).format(parsed);

  const mapped = WEEKDAY_MAP[shortWeekday] ?? { col: 'senin' as DayColumnKey, label: 'Senin' };
  return {
    workDate,
    monthKey,
    dayCol: mapped.col,
    dayLabel: mapped.label,
  };
}

export function getJakartaInfoForDate(dateStr: string): TodayJakartaInfo {
  const clean = String(dateStr ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return getTodayJakartaInfo();
  return buildJakartaInfo(clean);
}

export function getTodayJakartaInfo(): TodayJakartaInfo {
  const now = new Date();
  const workDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return buildJakartaInfo(workDate);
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

export async function fetchActivePickersWithScores(workDate?: string): Promise<FetchActivePickersResult> {
  const today = workDate ? getJakartaInfoForDate(workDate) : getTodayJakartaInfo();
  const scope = getPickerBranchScope();

  const loadScheduleRows = async (withPickerTabFilter: boolean) => {
    let query = vpsScheduleSupabase
      .from(scope.scheduleTable)
      .select(`shift_key, staff_name, tab_key, ${today.dayCol}`)
      .eq('month_key', today.monthKey);
    if (withPickerTabFilter) {
      query = query.eq('tab_key', 'picker');
    }
    return await query;
  };

  let scheduleRows: Array<Record<string, unknown>> | null = null;
  let scheduleError: SupabaseErrorLike | null = null;

  const pickerTabResult = await loadScheduleRows(true);
  if (pickerTabResult.error) {
    scheduleError = pickerTabResult.error as SupabaseErrorLike;
  } else {
    scheduleRows = (pickerTabResult.data ?? []) as Array<Record<string, unknown>>;
    if (scheduleRows.length === 0) {
      // Sebagian instance leader memakai tab_key berbeda → ambil baris yang jelas berlabel picker
      const looseResult = await loadScheduleRows(false);
      if (looseResult.error) {
        scheduleError = looseResult.error as SupabaseErrorLike;
      } else {
        scheduleRows = ((looseResult.data ?? []) as Array<Record<string, unknown>>).filter((row) => {
          const tab = String(row.tab_key ?? '').trim().toLowerCase();
          return tab.includes('pick');
        });
      }
    }
  }

  if (scheduleError) {
    const missingTable = isMissingTableError(scheduleError);
    return {
      pickers: [],
      today,
      branchKey: scope.key,
      branchLabel: scope.label,
      scheduleTable: scope.scheduleTable,
      claimsTable: scope.claimsTable,
      exclusionsTable: scope.exclusionsTable,
      sqlFile: scope.sqlFile,
      claimsTableReady: false,
      exclusionsTableReady: false,
      excludedNames: getLocalExcludedPickers(today.workDate),
      excludedMeta: {},
      error: missingTable
        ? `Jadwal picker ${scope.label} belum tersedia: tabel ${scope.scheduleTable} tidak ditemukan di Supabase VPS. Jalankan file ${scope.sqlFile} di SQL Editor VPS.`
        : `Gagal memuat jadwal picker ${scope.label} dari VPS: ${scheduleError.message ?? 'unknown error'}`,
    };
  }

  let claimsTableReady = true;
  const claimMap = new Map<string, { assignCount: number; lastClaimedBy: string | null; lastClaimedAt: string | null }>();

  const { data: claimRows, error: claimError } = await vpsScheduleSupabase
    .from(scope.claimsTable)
    .select('shift_key, staff_name, assign_count, last_claimed_by, last_claimed_at')
    .eq('work_date', today.workDate);

  if (claimError) {
    claimsTableReady = false;
  } else if (claimRows) {
    for (const row of claimRows) {
      const rawName = String(row.staff_name ?? '').trim().toUpperCase();
      if (!rawName) continue;
      // Baris lama bisa masih menyimpan shift_key usang ('akmal'/'rian').
      // Pakai coerceShiftKey agar tetap cocok dengan picker yang sudah dinormalkan.
      const shiftKey = coerceShiftKey(row.shift_key as string | null | undefined);
      const nextCount = Number(row.assign_count ?? 0);
      const nextAt = row.last_claimed_at ?? null;
      const nextBy = row.last_claimed_by ?? null;
      // Sebagian baris lama menyimpan gabungan nama ("GITA, MILA") untuk satu
      // klaim batch. Jadwal menyimpan nama per orang, jadi pecah dan beri tiap
      // orang skor yang sama agar join tetap ketemu.
      const names = rawName
        .split(/[,;/|]+/)
        .map((n) => n.trim())
        .filter(Boolean);
      for (const staffName of names.length > 0 ? names : [rawName]) {
        const key = `${shiftKey}::${staffName}`;
        const prev = claimMap.get(key);
        if (!prev) {
          claimMap.set(key, {
            assignCount: nextCount,
            lastClaimedBy: nextBy,
            lastClaimedAt: nextAt,
          });
        } else {
          // Beberapa baris lama bisa memetakan ke bucket yang sama → gabungkan.
          const prevAt = prev.lastClaimedAt ? Date.parse(prev.lastClaimedAt) : 0;
          const nextAtMs = nextAt ? Date.parse(nextAt) : 0;
          claimMap.set(key, {
            assignCount: prev.assignCount + nextCount,
            lastClaimedBy: nextAtMs >= prevAt ? (nextBy ?? prev.lastClaimedBy) : prev.lastClaimedBy,
            lastClaimedAt: nextAtMs >= prevAt ? nextAt : prev.lastClaimedAt,
          });
        }
      }
    }
  }

  let exclusionsTableReady = true;
  const excludedNames = new Set<string>();
  const excludedMeta: Record<string, ExcludedPickerMeta> = {};

  const { data: exclRows, error: exclError } = await vpsScheduleSupabase
    .from(scope.exclusionsTable)
    .select('staff_name, excluded_by, excluded_at')
    .eq('work_date', today.workDate);

  if (exclError) {
    exclusionsTableReady = false;
    latestDbExcluded = {
      workDate: today.workDate,
      branchKey: scope.key,
      names: getLocalExcludedPickers(today.workDate),
      ready: false,
    };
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
    latestDbExcluded = {
      workDate: today.workDate,
      branchKey: scope.key,
      names: new Set(excludedNames),
      ready: true,
    };
    writeLocalExcludedPickers(excludedNames, today.workDate);
  }

  const activePickers: ActivePickerItem[] = [];
  const activeKeySet = new Set<string>();
  for (const row of (scheduleRows || []) as Array<Record<string, unknown>>) {
    const dayStatus = String(row[today.dayCol] ?? '').trim().toUpperCase();
    if (dayStatus !== 'MASUK') continue;

    const shiftKey: ShiftKey = coerceShiftKey(row.shift_key as string | null | undefined);
    const staffName = String(row.staff_name ?? '').trim().toUpperCase();
    if (!staffName) continue;

    const claim = claimMap.get(`${shiftKey}::${staffName}`);
    activeKeySet.add(`${shiftKey}::${staffName}`);
    activePickers.push({
      staffName,
      shiftKey,
      shiftLabel: getShiftLabelForBranch(shiftKey),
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
      .like('key', `${scope.extraKeyPrefix}${today.workDate}:%`);
    if (Array.isArray(extraRows)) {
      for (const row of extraRows) {
        if (!row?.value) continue;
        try {
          const parsed =
            typeof row.value === 'string'
              ? (JSON.parse(row.value) as { shiftKey?: unknown; staffName?: unknown })
              : (row.value as { shiftKey?: unknown; staffName?: unknown });
          const shiftKey: ShiftKey = coerceShiftKey(
            typeof parsed.shiftKey === 'string' ? parsed.shiftKey : null
          );
          const staffName = String(parsed.staffName ?? '').trim().toUpperCase();
          if (!staffName || activeKeySet.has(`${shiftKey}::${staffName}`)) continue;
          activeKeySet.add(`${shiftKey}::${staffName}`);
          const claim = claimMap.get(`${shiftKey}::${staffName}`);
          activePickers.push({
            staffName,
            shiftKey,
            shiftLabel: getShiftLabelForBranch(shiftKey),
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
    branchKey: scope.key,
    branchLabel: scope.label,
    scheduleTable: scope.scheduleTable,
    claimsTable: scope.claimsTable,
    exclusionsTable: scope.exclusionsTable,
    sqlFile: scope.sqlFile,
  };
}

export function getLeastAssignedPicker(
  pickers: ActivePickerItem[],
  excludeNames?: Set<string>,
  shiftFilter?: LockedShift,
  workDate?: string
): ActivePickerItem | null {
  const persistedExcluded = getExcludedPickers(workDate);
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
  const scope = getPickerBranchScope();
  let query = vpsScheduleSupabase
    .from(scope.claimsTable)
    .update({
      assign_count: 0,
      last_claimed_by: null,
      last_claimed_at: null,
    })
    .eq('work_date', targetDate);

  if (shiftKey && shiftKey !== 'all') {
    query = query.eq('shift_key', coerceShiftKey(shiftKey));
  }
  if (staffName) {
    query = query.eq('staff_name', staffName.trim().toUpperCase());
  }

  const { error } = await query;
  if (error) {
    return { ok: false, error: `Gagal mereset skor picker: ${error.message}` };
  }
  void clearPickerClaimLogs(
    targetDate,
    shiftKey && shiftKey !== 'all' ? coerceShiftKey(shiftKey) : shiftKey,
    staffName
  );
  return { ok: true };
}

export async function claimPickerSlot(
  shiftKey: ShiftKey,
  staffName: string,
  expectedCount: number,
  claimedBy?: string | null,
  workDate?: string
): Promise<ClaimPickerResult> {
  const today = workDate ? getJakartaInfoForDate(workDate) : getTodayJakartaInfo();
  const scope = getPickerBranchScope();
  const cleanName = staffName.trim().toUpperCase();
  const pcLabel = getPcIdentifier(claimedBy);
  const safeShiftKey = coerceShiftKey(shiftKey);

  const { data, error } = await vpsScheduleSupabase.rpc(scope.claimRpc, {
    p_work_date: today.workDate,
    p_shift_key: safeShiftKey,
    p_staff_name: cleanName,
    p_claimed_by: pcLabel,
    p_expected_count: expectedCount,
  });

  if (error) {
    const hint = isMissingTableError(error as SupabaseErrorLike)
      ? ` Jalankan file ${scope.sqlFile} di SQL Editor VPS.`
      : '';
    return {
      ok: false,
      newCount: expectedCount,
      currentCount: expectedCount,
      claimedBy: null,
      errorMessage: `Gagal memverifikasi picker ${scope.label} ke server: ${error.message}.${hint}`,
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
  addedBy?: string | null,
  workDate?: string
): Promise<{ ok: boolean; picker?: ActivePickerItem; error?: string }> {
  const cleanName = staffName.trim().toUpperCase();
  if (!cleanName) {
    return { ok: false, error: 'Nama picker wajib diisi' };
  }
  const today = workDate ? getJakartaInfoForDate(workDate) : getTodayJakartaInfo();
  const scope = getPickerBranchScope();
  const safeShiftKey = coerceShiftKey(shiftKey);
  const key = `${scope.extraKeyPrefix}${today.workDate}:${safeShiftKey}:${cleanName}`;
  const payload = {
    workDate: today.workDate,
    shiftKey: safeShiftKey,
    staffName: cleanName,
    addedBy: getPcIdentifier(addedBy),
    addedAt: new Date().toISOString(),
  };

  try {
    const { error } = await supabase.from('app_settings').upsert(
      {
        key,
        value: JSON.stringify(payload),
        description: `Picker tambahan harian (${safeShiftKey}) ${cleanName} tanggal ${today.workDate}`,
      },
      { onConflict: 'key' }
    );
    if (error) {
      return { ok: false, error: `Gagal menyimpan picker tambahan: ${error.message}` };
    }

    // Jika nama tersebut sebelumnya masuk pengecualian hari ini, pulihkan otomatis
    try {
      await vpsScheduleSupabase
        .from(scope.exclusionsTable)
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
        shiftKey: safeShiftKey,
        shiftLabel: getShiftLabelForBranch(safeShiftKey),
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
  const scope = getPickerBranchScope();

  const channel = vpsScheduleSupabase
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: scope.scheduleTable,
        ...(scope.key === 'jakarta' ? { filter: 'tab_key=eq.picker' } : {}),
      },
      () => onUpdate()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: scope.claimsTable,
      },
      () => onUpdate()
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: scope.exclusionsTable,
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
