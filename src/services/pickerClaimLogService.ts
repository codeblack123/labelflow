import { supabase } from '../supabaseClient';
import { getTodayJakartaInfo, ShiftKey } from './pickerScheduleService';

const PICKER_LOG_KEY_PREFIX = 'picker_log:';

export interface PickerClaimLogEntry {
  key: string;
  workDate: string;
  shiftKey: ShiftKey;
  staffName: string;
  claimSeq: number;
  source: string;
  excelFilename: string;
  pdfFilenames: string[];
  matchedCount?: number | null;
  totalExcelAwb?: number | null;
  warehouseName?: string | null;
  claimedBy?: string | null;
  claimedAt: string;
  batchNumber?: number | null;
}

export function buildPickerClaimLogKey(
  workDate: string,
  shiftKey: ShiftKey,
  staffName: string,
  claimSeq: number
): string {
  const cleanName = staffName.trim().toUpperCase();
  const seq = String(Math.max(1, claimSeq)).padStart(4, '0');
  return `${PICKER_LOG_KEY_PREFIX}${workDate}:${shiftKey}:${cleanName}:${seq}`;
}

export async function recordPickerClaimLog(
  entry: Omit<PickerClaimLogEntry, 'key'>
): Promise<PickerClaimLogEntry | null> {
  const cleanName = entry.staffName.trim().toUpperCase();
  const key = buildPickerClaimLogKey(entry.workDate, entry.shiftKey, cleanName, entry.claimSeq);
  const fullEntry: PickerClaimLogEntry = {
    ...entry,
    staffName: cleanName,
    key,
  };

  try {
    const { error } = await supabase.from('app_settings').upsert(
      {
        key,
        value: JSON.stringify(fullEntry),
        description: `Log batch picker ${cleanName} (${entry.shiftKey}) #${entry.claimSeq} tanggal ${entry.workDate}`,
      },
      { onConflict: 'key' }
    );
    if (error) {
      console.warn('[PICKER_LOG] Gagal menyimpan log batch picker:', error.message);
      return null;
    }
    return fullEntry;
  } catch (err) {
    console.warn('[PICKER_LOG] Error menyimpan log batch picker:', err);
    return null;
  }
}

export async function updatePickerClaimLogStats(
  entry: PickerClaimLogEntry | null,
  patch: { matchedCount?: number | null; totalExcelAwb?: number | null }
): Promise<void> {
  if (!entry) return;
  const updated: PickerClaimLogEntry = {
    ...entry,
    matchedCount: patch.matchedCount ?? entry.matchedCount ?? null,
    totalExcelAwb: patch.totalExcelAwb ?? entry.totalExcelAwb ?? null,
  };
  try {
    await supabase.from('app_settings').upsert(
      {
        key: entry.key,
        value: JSON.stringify(updated),
        description: `Log batch picker ${updated.staffName} (${updated.shiftKey}) #${updated.claimSeq} tanggal ${updated.workDate}`,
      },
      { onConflict: 'key' }
    );
  } catch {
    // Non-blocking enrichment
  }
}

export async function fetchPickerClaimLogsForDate(
  workDate?: string
): Promise<PickerClaimLogEntry[]> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  const prefix = `${PICKER_LOG_KEY_PREFIX}${targetDate}:`;

  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('key, value')
      .like('key', `${prefix}%`)
      .order('key', { ascending: true });

    if (error || !Array.isArray(data)) return [];

    const logs: PickerClaimLogEntry[] = [];
    for (const row of data) {
      if (!row?.value) continue;
      try {
        const parsed =
          typeof row.value === 'string'
            ? (JSON.parse(row.value) as Partial<PickerClaimLogEntry>)
            : (row.value as Partial<PickerClaimLogEntry>);
        if (!parsed.staffName || !parsed.shiftKey || !parsed.claimSeq) continue;
        logs.push({
          key: row.key,
          workDate: parsed.workDate || targetDate,
          shiftKey: parsed.shiftKey,
          staffName: String(parsed.staffName).toUpperCase(),
          claimSeq: Number(parsed.claimSeq),
          source: parsed.source || 'Upload Label',
          excelFilename: parsed.excelFilename || '-',
          pdfFilenames: Array.isArray(parsed.pdfFilenames) ? parsed.pdfFilenames : [],
          matchedCount: parsed.matchedCount ?? null,
          totalExcelAwb: parsed.totalExcelAwb ?? null,
          warehouseName: parsed.warehouseName ?? null,
          claimedBy: parsed.claimedBy ?? null,
          claimedAt: parsed.claimedAt || '',
          batchNumber: parsed.batchNumber ?? null,
        });
      } catch {
        // Ignore malformed log row
      }
    }

    logs.sort((a, b) => a.claimSeq - b.claimSeq);
    return logs;
  } catch {
    return [];
  }
}

export async function clearPickerClaimLogs(
  workDate?: string,
  shiftKey?: ShiftKey | 'all',
  staffName?: string
): Promise<void> {
  const targetDate = workDate || getTodayJakartaInfo().workDate;
  let prefix = `${PICKER_LOG_KEY_PREFIX}${targetDate}:`;

  if (shiftKey === 'akmal' || shiftKey === 'rian') {
    prefix += `${shiftKey}:`;
    if (staffName) {
      prefix += `${staffName.trim().toUpperCase()}:`;
    }
  }

  try {
    await supabase.from('app_settings').delete().like('key', `${prefix}%`);
  } catch {
    // Non-blocking cleanup
  }
}
