import { supabase } from '../supabaseClient';
import { vpsScheduleSupabase } from '../vpsScheduleClient';
import {
  ActivePickerItem,
  getBranchShifts,
  getPickerBranchScope,
  getPickerBranchScopeByLogKey,
  getTodayJakartaInfo,
  ShiftKey,
} from './pickerScheduleService';
import { getR2DownloadLinks } from '../utils/r2Storage';

/** Prefix key app_settings per cabang agar log batch picker Jakarta & Surabaya tidak tercampur. */
function getPickerLogKeyPrefix(): string {
  return getPickerBranchScope().logKeyPrefix;
}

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
  historyId?: string | null;
}

export function buildPdfSignature(pdfFilenames?: string[] | null): string {
  return (pdfFilenames || [])
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join('|');
}

export function buildBatchSignature(
  excelFilename?: string | null,
  pdfFilenames?: string[] | null
): string {
  const ex = (excelFilename || '').trim().toLowerCase();
  const pdfs = buildPdfSignature(pdfFilenames);
  if (!ex && !pdfs) return '';
  return `${ex}::${pdfs}`;
}

export async function hasExistingPickerClaimForBatch(params: {
  workDate?: string;
  staffName: string;
  excelFilename?: string | null;
  pdfFilenames?: string[] | null;
}): Promise<boolean> {
  const sig = buildBatchSignature(params.excelFilename, params.pdfFilenames);
  const pdfSig = buildPdfSignature(params.pdfFilenames);
  if (!sig && !pdfSig) return false;
  const cleanName = params.staffName.trim().toUpperCase();
  const logs = await fetchPickerClaimLogsForDate(params.workDate);
  return logs.some((l) => {
    if (l.staffName !== cleanName) return false;
    if (sig && buildBatchSignature(l.excelFilename, l.pdfFilenames) === sig) return true;
    // Cegah dobel hitung jika PDF yang sama persis diproses ulang hari ini meski Excel baru diekspor ulang
    if (pdfSig && buildPdfSignature(l.pdfFilenames) === pdfSig) return true;
    return false;
  });
}

export function buildPickerClaimLogKey(
  workDate: string,
  shiftKey: ShiftKey,
  staffName: string,
  claimSeq: number
): string {
  const cleanName = staffName.trim().toUpperCase();
  const seq = String(Math.max(1, claimSeq)).padStart(4, '0');
  return `${getPickerLogKeyPrefix()}${workDate}:${shiftKey}:${cleanName}:${seq}`;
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
  const prefix = `${getPickerLogKeyPrefix()}${targetDate}:`;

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
          historyId: parsed.historyId ?? null,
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
  let prefix = `${getPickerLogKeyPrefix()}${targetDate}:`;

  if (shiftKey && shiftKey !== 'all') {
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

export async function deletePickerClaimLogAndDecrement(
  log: PickerClaimLogEntry
): Promise<{ ok: boolean; newCount?: number; errorMessage?: string }> {
  try {
    const { error: delErr } = await supabase
      .from('app_settings')
      .delete()
      .eq('key', log.key);

    if (delErr) {
      return { ok: false, errorMessage: delErr.message };
    }

    // Tabel claim mengikuti cabang dari key log (Jakarta / kalindosby_*)
    const scope = getPickerBranchScopeByLogKey(log.key);

    const { data: claimRow, error: fetchErr } = await vpsScheduleSupabase
      .from(scope.claimsTable)
      .select('assign_count')
      .eq('work_date', log.workDate)
      .eq('shift_key', log.shiftKey)
      .eq('staff_name', log.staffName)
      .maybeSingle();

    if (fetchErr) {
      return { ok: false, errorMessage: fetchErr.message };
    }

    const currentCount = Number(claimRow?.assign_count ?? 0);
    const nextCount = Math.max(0, currentCount - 1);

    if (claimRow) {
      const { error: updErr } = await vpsScheduleSupabase
        .from(scope.claimsTable)
        .update({ assign_count: nextCount })
        .eq('work_date', log.workDate)
        .eq('shift_key', log.shiftKey)
        .eq('staff_name', log.staffName);

      if (updErr) {
        return { ok: false, errorMessage: updErr.message };
      }
    }

    return { ok: true, newCount: nextCount };
  } catch (err: any) {
    return { ok: false, errorMessage: err?.message || 'Gagal membatalkan log batch' };
  }
}

function findBytes(haystack: Uint8Array, needle: Uint8Array, fromIndex: number): number {
  const limit = haystack.length - needle.length;
  outer: for (let i = fromIndex; i <= limit; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

async function inflateStreamBytes(
  chunk: Uint8Array,
  format: 'deflate' | 'deflate-raw'
): Promise<string | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream(format);
    const stream = new Blob([new Uint8Array(chunk)]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new TextDecoder('latin1').decode(ab);
  } catch {
    return null;
  }
}

function matchPickerInPdfText(text: string, knownUpperNames: string[]): string | null {
  // Collapse PDF literal string boundaries like )( or ) -12 ( in TJ arrays
  const normalized = text
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\)\s*-?\d*(?:\.\d+)?\s*\(/g, '');

  const m = normalized.match(/(?:PICKER|PIC)\s*:\s*([A-Z0-9 _.-]{2,30})/i);
  if (m && m[1]) {
    const raw = m[1].trim().toUpperCase();
    for (const name of knownUpperNames) {
      if (raw === name || raw.startsWith(`${name} `) || raw.startsWith(`${name}\\`) || raw.startsWith(`${name})`)) {
        return name;
      }
    }
  }

  for (const name of knownUpperNames) {
    if (
      normalized.includes(`PICKER: ${name}`) ||
      normalized.includes(`PIC : ${name}`) ||
      normalized.includes(`PIC: ${name}`)
    ) {
      return name;
    }
  }
  return null;
}

export async function extractPickerNameFromPdfBuffer(
  buffer: ArrayBuffer,
  knownNames: string[]
): Promise<string | null> {
  const knownUpperNames = Array.from(
    new Set(knownNames.map((n) => n.trim().toUpperCase()).filter(Boolean))
  ).sort((a, b) => b.length - a.length);

  if (knownUpperNames.length === 0) return null;

  const bytes = new Uint8Array(buffer);
  const startMarker = new TextEncoder().encode('stream');
  const endMarker = new TextEncoder().encode('endstream');
  const latin1 = new TextDecoder('latin1');

  let pos = 0;
  let inspectedStreams = 0;
  while (pos < bytes.length && inspectedStreams < 60) {
    const sIdx = findBytes(bytes, startMarker, pos);
    if (sIdx === -1) break;
    let dataStart = sIdx + startMarker.length;
    if (bytes[dataStart] === 13 && bytes[dataStart + 1] === 10) dataStart += 2;
    else if (bytes[dataStart] === 10 || bytes[dataStart] === 13) dataStart += 1;

    const eIdx = findBytes(bytes, endMarker, dataStart);
    if (eIdx === -1) break;
    pos = eIdx + endMarker.length;

    let dataEnd = eIdx;
    while (dataEnd > dataStart && (bytes[dataEnd - 1] === 10 || bytes[dataEnd - 1] === 13)) {
      dataEnd--;
    }

    const len = dataEnd - dataStart;
    if (len <= 0 || len > 512 * 1024) continue; // Skip image/font binary streams
    inspectedStreams++;

    const slice = bytes.subarray(dataStart, dataEnd);
    const rawText = latin1.decode(slice);
    const rawMatch = matchPickerInPdfText(rawText, knownUpperNames);
    if (rawMatch) return rawMatch;

    if (slice[0] === 0x78) {
      const inflated = await inflateStreamBytes(slice, 'deflate');
      if (inflated) {
        const hit = matchPickerInPdfText(inflated, knownUpperNames);
        if (hit) return hit;
      }
    }
  }

  return null;
}

export interface BackfillProgress {
  scanned: number;
  total: number;
  foundForTarget: number;
  foundTotal: number;
}

export async function backfillPickerLogsFromR2History(params: {
  workDate?: string;
  knownPickers: ActivePickerItem[];
  targetStaffName?: string;
  targetExpectedCount?: number;
  targetLastClaimedAt?: string | null;
  user?: { username?: string; assigned_warehouses?: string[] } | null;
  onProgress?: (p: BackfillProgress) => void;
}): Promise<{ logs: PickerClaimLogEntry[]; foundForTarget: number; foundTotal: number }> {
  const workDate = params.workDate || getTodayJakartaInfo().workDate;
  // 00:00 WIB = previous day 17:00:00Z
  const [y, m, d] = workDate.split('-').map(Number);
  const startUtcIso = new Date(Date.UTC(y, m - 1, d, 0, 0, 0) - 7 * 3600 * 1000).toISOString();
  const endUtcIso = new Date(Date.UTC(y, m - 1, d + 1, 0, 0, 0) - 7 * 3600 * 1000).toISOString();

  const existingLogs = await fetchPickerClaimLogsForDate(workDate);
  const existingHistoryIds = new Set(
    existingLogs.map((l) => l.historyId).filter((id): id is string => Boolean(id))
  );
  const seenBatchKeys = new Set<string>();
  for (const l of existingLogs) {
    const sig = buildBatchSignature(l.excelFilename, l.pdfFilenames);
    if (sig) seenBatchKeys.add(`${l.staffName}::${sig}`);
  }

  // Track next available sequence number per shiftKey:staffName
  const usedSeqMap = new Map<string, Set<number>>();
  for (const l of existingLogs) {
    const k = `${l.shiftKey}:${l.staffName}`;
    if (!usedSeqMap.has(k)) usedSeqMap.set(k, new Set());
    usedSeqMap.get(k)!.add(l.claimSeq);
  }
  const allocateNextSeq = (shiftKey: ShiftKey, staffName: string): number => {
    const k = `${shiftKey}:${staffName}`;
    if (!usedSeqMap.has(k)) usedSeqMap.set(k, new Set());
    const used = usedSeqMap.get(k)!;
    let seq = 1;
    while (used.has(seq)) seq++;
    used.add(seq);
    return seq;
  };

  const pickerShiftMap = new Map<string, ShiftKey>();
  const knownNames: string[] = [];
  for (const p of params.knownPickers) {
    const up = p.staffName.trim().toUpperCase();
    if (!pickerShiftMap.has(up)) {
      pickerShiftMap.set(up, p.shiftKey);
      knownNames.push(up);
    }
  }

  const { data: histRows, error } = await supabase
    .from('label_process_history')
    .select('id, created_at, excel_filename, pdf_filenames, matched_count, total_excel_awb, username, tenant_id, r2_files')
    .gte('created_at', startUtcIso)
    .lt('created_at', endUtcIso)
    .order('created_at', { ascending: true });

  if (error || !Array.isArray(histRows)) {
    return { logs: existingLogs, foundForTarget: 0, foundTotal: 0 };
  }

  type HistRow = {
    id: string;
    created_at: string;
    excel_filename: string;
    pdf_filenames: string[] | null;
    matched_count: number | null;
    total_excel_awb: number | null;
    username: string | null;
    tenant_id: string | null;
    r2_files: { gudang_id?: string; batch_date?: string } | null;
  };

  let candidates = (histRows as HistRow[]).filter(
    (r) => !existingHistoryIds.has(r.id) && r.r2_files?.gudang_id
  );

  // If targeting a picker whose last_claimed_at is known, scan rows up to that time (+15m) first
  if (params.targetLastClaimedAt) {
    const cutoffMs = new Date(params.targetLastClaimedAt).getTime() + 15 * 60 * 1000;
    const beforeOrNear = candidates.filter((r) => new Date(r.created_at).getTime() <= cutoffMs);
    const after = candidates.filter((r) => new Date(r.created_at).getTime() > cutoffMs);
    candidates = [...beforeOrNear, ...after];
  }

  const targetUpper = params.targetStaffName?.trim().toUpperCase();
  let foundForTarget = existingLogs.filter((l) => l.staffName === targetUpper).length;
  let foundTotal = 0;
  let scanned = 0;
  const total = candidates.length;
  let cursor = 0;
  let stopEarly = false;

  const worker = async () => {
    while (!stopEarly) {
      const idx = cursor++;
      if (idx >= candidates.length) break;
      const row = candidates[idx];
      try {
        const links = await getR2DownloadLinks({
          historyId: row.id,
          gudangId: row.r2_files?.gudang_id,
          batchDate: row.r2_files?.batch_date || row.created_at,
          type: 'pdf-result',
          excelFilename: row.excel_filename,
          pdfFilenames: row.pdf_filenames || [],
          user: params.user,
        });

        const pdfUrl = links[0]?.url;
        if (pdfUrl) {
          const resp = await fetch(pdfUrl);
          if (resp.ok) {
            const buf = await resp.arrayBuffer();
            const detectedName = await extractPickerNameFromPdfBuffer(buf, knownNames);
            if (detectedName) {
              const sig = buildBatchSignature(row.excel_filename, row.pdf_filenames);
              const batchKey = sig ? `${detectedName}::${sig}` : '';
              if (batchKey && seenBatchKeys.has(batchKey)) {
                continue;
              }
              if (batchKey) seenBatchKeys.add(batchKey);

              const shiftKey = pickerShiftMap.get(detectedName) || getBranchShifts()[0]?.key || 'akmal';
              const claimSeq = allocateNextSeq(shiftKey, detectedName);
              await recordPickerClaimLog({
                workDate,
                shiftKey,
                staffName: detectedName,
                claimSeq,
                source: 'Arsip R2',
                excelFilename: row.excel_filename || '-',
                pdfFilenames: Array.isArray(row.pdf_filenames) ? row.pdf_filenames : [],
                matchedCount: row.matched_count ?? null,
                totalExcelAwb: row.total_excel_awb ?? null,
                warehouseName: row.tenant_id || null,
                claimedBy: row.username || null,
                claimedAt: row.created_at,
                historyId: row.id,
              });
              foundTotal++;
              if (targetUpper && detectedName === targetUpper) {
                foundForTarget++;
                if (
                  params.targetExpectedCount &&
                  foundForTarget >= params.targetExpectedCount
                ) {
                  stopEarly = true;
                }
              }
            }
          }
        }
      } catch {
        // Skip unreadable R2 item
      } finally {
        scanned++;
        params.onProgress?.({ scanned, total, foundForTarget, foundTotal });
      }
    }
  };

  const concurrency = Math.min(4, Math.max(1, candidates.length));
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const refreshed = await fetchPickerClaimLogsForDate(workDate);
  return { logs: refreshed, foundForTarget, foundTotal };
}
