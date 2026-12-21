import { API_CONFIG } from '../constants';

export type R2FileKind = 'excel' | 'pdf_original' | 'pdf_result' | 'packing_list';

export interface R2ManifestFile {
    kind: R2FileKind;
    key: string;
    filename: string;
    content_type: string;
    size: number;
}

export interface R2ArchiveInput {
    historyId: string;
    gudangId?: string | null;
    batchDate?: string | null;
    excelFile?: File | null;
    pdfFiles?: File[];
    resultPdfBlob?: Blob | null;
    resultPdfBase64?: string | null;
    packingListExcelBlob?: Blob | null;
    packingListContent?: string | null;
    user?: {
        username?: string;
        role?: string;
        tenant_id?: string;
        assigned_warehouses?: string[];
    } | null;
    onStatus?: (msg: string) => void;
}

interface StoredR2Session {
    token: string;
    expires_at: string;
    user: {
        username: string;
        role: string;
        tenant_id: string;
        allowed_warehouses: string[];
    };
}

const R2_SESSION_KEY = 'r2_session';
const R2_SESSION_TIMEOUT_MS = 10_000;
const R2_SESSION_COOLDOWN_MS = 60_000;
let activeUploadCount = 0;
// Setelah kegagalan tingkat jaringan (Worker mati, CORS, offline), jangan ulangi
// permintaan sesi untuk setiap file dalam batch yang sama. Tanpa ini, satu batch
// 50 file menghasilkan 50 percobaan gagal dan 50 baris log yang sama.
let r2SessionCooldownUntil = 0;

function updateBeforeUnloadGuard() {
    if (typeof window === 'undefined') return;
    if (activeUploadCount > 0) {
        window.onbeforeunload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = 'Upload arsip PDF/Excel ke Cloudflare R2 masih berjalan. Yakin ingin menutup halaman?';
            return e.returnValue;
        };
    } else if (window.onbeforeunload) {
        window.onbeforeunload = null;
    }
}

export function getR2BrokerUrl(): string {
    return (API_CONFIG.R2_BROKER_URL || '').replace(/\/+$/, '');
}

export function clearR2Session(): void {
    r2SessionCooldownUntil = 0;
    try {
        localStorage.removeItem(R2_SESSION_KEY);
    } catch {
        // Ignore storage errors
    }
}

function readStoredR2Session(): StoredR2Session | null {
    try {
        const raw = localStorage.getItem(R2_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as StoredR2Session;
        if (!parsed?.token || !parsed?.expires_at) return null;
        if (new Date(parsed.expires_at).getTime() <= Date.now() + 60_000) {
            localStorage.removeItem(R2_SESSION_KEY);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export async function loginR2Session(username: string, password: string): Promise<string | null> {
    const baseUrl = getR2BrokerUrl();
    if (!baseUrl || !username || !password) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), R2_SESSION_TIMEOUT_MS);

    try {
        const res = await fetch(`${baseUrl}/auth/session`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username.trim(), password }),
            signal: controller.signal,
        });

        if (res.status === 401 || res.status === 403) {
            // Kredensial ditolak. Bukan masalah jaringan, jadi tidak perlu cooldown:
            // percobaan berikutnya dengan kredensial benar harus tetap jalan.
            console.warn('[R2] Sesi R2 ditolak: username atau kata sandi tidak valid.');
            return null;
        }

        if (!res.ok) {
            r2SessionCooldownUntil = Date.now() + R2_SESSION_COOLDOWN_MS;
            console.warn(
                `[R2] Broker R2 membalas ${res.status}. Arsip file dilewati, data utama tetap tersimpan.`
            );
            return null;
        }

        const data = (await res.json()) as StoredR2Session;
        if (data?.token) {
            r2SessionCooldownUntil = 0;
            localStorage.setItem(R2_SESSION_KEY, JSON.stringify(data));
            return data.token;
        }
        return null;
    } catch (err) {
        r2SessionCooldownUntil = Date.now() + R2_SESSION_COOLDOWN_MS;
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        console.warn(
            aborted
                ? `[R2] Broker R2 tidak merespons dalam ${R2_SESSION_TIMEOUT_MS / 1000} detik. Arsip file dilewati.`
                : '[R2] Tidak dapat menghubungi broker R2 (jaringan/CORS). Arsip file dilewati, data utama tetap tersimpan.'
        );
        return null;
    } finally {
        clearTimeout(timer);
    }
}

export async function ensureR2Session(user?: { username?: string } | null): Promise<string | null> {
    if (Date.now() < r2SessionCooldownUntil) return null;

    const existing = readStoredR2Session();
    if (existing) {
        const currentUsername = (user?.username || '').trim().toLowerCase();
        const tokenUsername = (existing.user?.username || '').trim().toLowerCase();
        if (
            !currentUsername ||
            tokenUsername === currentUsername ||
            tokenUsername === `${currentUsername}@labelflow.com` ||
            currentUsername === `${tokenUsername}@labelflow.com`
        ) {
            return existing.token;
        }
        clearR2Session();
    }

    // 1. Exchange existing user_session credentials if present (works even without logout/relogin)
    try {
        const userSessionRaw = localStorage.getItem('user_session');
        if (userSessionRaw) {
            const sess = JSON.parse(userSessionRaw) as { username?: string; password?: string };
            if (sess?.username && sess?.password) {
                const token = await loginR2Session(sess.username, sess.password);
                if (token) return token;
            }
        }
    } catch {
        // Ignore parse errors
    }

    // 2. Exchange saved remember_me credentials if available
    try {
        const savedCredsRaw = localStorage.getItem('remember_me_creds');
        if (savedCredsRaw) {
            const creds = JSON.parse(savedCredsRaw) as { u?: string; p?: string };
            if (creds?.u && creds?.p) {
                return await loginR2Session(creds.u, creds.p);
            }
        }
    } catch {
        // Ignore parse errors
    }

    return null;
}

export function resolveEffectiveGudangId(
    explicitGudangId?: string | null,
    user?: { assigned_warehouses?: string[] } | null
): string | null {
    if (explicitGudangId) return explicitGudangId;
    try {
        const stored = localStorage.getItem('active_gudang_id');
        if (stored) return stored;
    } catch {
        // ignore
    }
    if (user?.assigned_warehouses && user.assigned_warehouses.length > 0) {
        return user.assigned_warehouses[0];
    }
    const existing = readStoredR2Session();
    if (existing?.user?.allowed_warehouses?.length) {
        return existing.user.allowed_warehouses[0];
    }
    return null;
}

function formatJakartaDate(date: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(date);
}

export function resolveWibBatchDate(dateOrIso?: string | null): string {
    if (dateOrIso) {
        const trimmed = dateOrIso.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            return trimmed;
        }
        const parsed = new Date(trimmed);
        if (!Number.isNaN(parsed.getTime())) {
            return formatJakartaDate(parsed);
        }
        if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
            return trimmed.slice(0, 10);
        }
    }
    return formatJakartaDate(new Date());
}

// Alias kompatibilitas agar pemanggil lama tetap berjalan dengan tanggal WIB (Asia/Jakarta)
export const resolveUtcBatchDate = resolveWibBatchDate;

function base64PdfToBlob(base64Str: string): Blob {
    const clean = base64Str.includes(',') ? base64Str.split(',')[1] : base64Str;
    const byteChars = atob(clean);
    const bytes = new Uint8Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) {
        bytes[i] = byteChars.charCodeAt(i);
    }
    return new Blob([bytes], { type: 'application/pdf' });
}

async function fetchPackingListExcelFromLocalBackend(params: {
    dateIso: string;
    excelName: string;
    pdfName: string;
    gudangId: string;
    username?: string;
    tenantId?: string;
}): Promise<Blob | null> {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        const qs = new URLSearchParams({
            date: params.dateIso,
            excel: params.excelName,
            pdf_name: params.pdfName,
            gudang_id: params.gudangId,
        });
        if (params.username) qs.set('username', params.username);
        if (params.tenantId) qs.set('tenant_id', params.tenantId);

        const res = await fetch(`${API_CONFIG.BASE_URL}/generate-packing-list?${qs.toString()}`, {
            signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) return null;
        const blob = await res.blob();
        return blob.size > 0 ? blob : null;
    } catch {
        return null;
    }
}

async function uploadSingleFileWithRetry(params: {
    token: string;
    historyId: string;
    gudangId: string;
    batchDate: string;
    kind: R2FileKind;
    filename: string;
    fileIndex?: number;
    body: Blob;
    contentType: string;
}): Promise<R2ManifestFile> {
    const baseUrl = getR2BrokerUrl();
    const qs = new URLSearchParams({
        history_id: params.historyId,
        gudang_id: params.gudangId,
        batch_date: params.batchDate,
        kind: params.kind,
        filename: params.filename,
        file_index: String(params.fileIndex || 0),
    });

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetch(`${baseUrl}/upload?${qs.toString()}`, {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${params.token}`,
                    'Content-Type': params.contentType,
                    'X-History-Id': params.historyId,
                    'X-Gudang-Id': params.gudangId,
                    'X-Batch-Date': params.batchDate,
                    'X-File-Kind': params.kind,
                    'X-Filename': encodeURIComponent(params.filename),
                    'X-File-Index': String(params.fileIndex || 0),
                },
                body: params.body,
            });
            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                throw new Error(`HTTP ${res.status}: ${errText}`);
            }
            const json = (await res.json()) as {
                key: string;
                kind: R2FileKind;
                filename: string;
                content_type: string;
                size: number;
            };
            return {
                kind: json.kind,
                key: json.key,
                filename: json.filename,
                content_type: json.content_type,
                size: json.size,
            };
        } catch (err: any) {
            lastErr = err instanceof Error ? err : new Error(String(err));
            if (attempt === 0) {
                await new Promise((r) => setTimeout(r, 800));
            }
        }
    }
    throw lastErr || new Error('Upload gagal');
}

/**
 * Archive 4 batch files (Excel original, PDF original(s), PDF custom result, Excel Packing List)
 * directly to Cloudflare R2 via the zero-key Worker broker.
 */
export async function archiveBatchToR2(input: R2ArchiveInput): Promise<boolean> {
    const baseUrl = getR2BrokerUrl();
    if (!baseUrl || !input.historyId) return false;

    const token = await ensureR2Session(input.user);
    const gudangId = resolveEffectiveGudangId(input.gudangId, input.user);
    if (!token || !gudangId) {
        const reason = !token
            ? 'Sesi R2 belum aktif (silakan logout & login ulang 1×)'
            : 'Gudang aktif belum terpilih';
        console.warn(`[R2] ${reason}`);
        input.onStatus?.(`⚠️ Arsip R2 dilewati: ${reason}`);
        return false;
    }

    const batchDate = resolveUtcBatchDate(input.batchDate);
    const createdIso = new Date().toISOString();
    const uploadTasks: Array<() => Promise<R2ManifestFile>> = [];

    if (input.excelFile) {
        const file = input.excelFile;
        uploadTasks.push(() =>
            uploadSingleFileWithRetry({
                token,
                historyId: input.historyId,
                gudangId,
                batchDate,
                kind: 'excel',
                filename: file.name,
                body: file,
                contentType:
                    file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            })
        );
    }

    if (input.pdfFiles && input.pdfFiles.length > 0) {
        input.pdfFiles.forEach((pdf, idx) => {
            uploadTasks.push(() =>
                uploadSingleFileWithRetry({
                    token,
                    historyId: input.historyId,
                    gudangId,
                    batchDate,
                    kind: 'pdf_original',
                    filename: pdf.name,
                    fileIndex: idx,
                    body: pdf,
                    contentType: 'application/pdf',
                })
            );
        });
    }

    const resultBlob =
        input.resultPdfBlob ||
        (input.resultPdfBase64 ? base64PdfToBlob(input.resultPdfBase64) : null);
    if (resultBlob) {
        uploadTasks.push(() =>
            uploadSingleFileWithRetry({
                token,
                historyId: input.historyId,
                gudangId,
                batchDate,
                kind: 'pdf_result',
                filename: 'Labels_Custom_Gabungan.pdf',
                body: resultBlob,
                contentType: 'application/pdf',
            })
        );
    }

    const excelName = input.excelFile?.name || 'orderan.xlsx';
    const pdfBaseName =
        input.pdfFiles && input.pdfFiles.length > 0
            ? input.pdfFiles[0].name.replace(/\.pdf$/i, '')
            : excelName.replace(/\.xlsx?$/i, '');

    let packingBlob: Blob | null = input.packingListExcelBlob || null;
    let packingFilename = `Packing_List_${pdfBaseName}.xlsx`;
    let packingMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    if (!packingBlob && input.excelFile) {
        packingBlob = await fetchPackingListExcelFromLocalBackend({
            dateIso: createdIso,
            excelName,
            pdfName: pdfBaseName,
            gudangId,
            username: input.user?.username,
            tenantId: input.user?.tenant_id,
        });
    }

    if (!packingBlob && input.packingListContent) {
        packingBlob = new Blob([input.packingListContent], { type: 'text/csv;charset=utf-8' });
        packingFilename = 'packing_list.csv';
        packingMime = 'text/csv;charset=utf-8';
    }

    if (packingBlob) {
        const finalPlBlob = packingBlob;
        uploadTasks.push(() =>
            uploadSingleFileWithRetry({
                token,
                historyId: input.historyId,
                gudangId,
                batchDate,
                kind: 'packing_list',
                filename: packingFilename,
                body: finalPlBlob,
                contentType: packingMime,
            })
        );
    }

    if (uploadTasks.length === 0) return false;

    activeUploadCount++;
    updateBeforeUnloadGuard();
    input.onStatus?.(`Mengarsipkan ${uploadTasks.length} file ke Cloudflare R2...`);

    try {
        const results = await Promise.allSettled(uploadTasks.map((fn) => fn()));
        const uploadedFiles: R2ManifestFile[] = [];
        for (const r of results) {
            if (r.status === 'fulfilled') {
                uploadedFiles.push(r.value);
            } else {
                console.warn('[R2] Gagal unggah salah satu file:', r.reason);
            }
        }

        if (uploadedFiles.length > 0) {
            await fetch(`${baseUrl}/batch/finalize`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    history_id: input.historyId,
                    gudang_id: gudangId,
                    batch_date: batchDate,
                    files: uploadedFiles,
                }),
            }).catch((err) => console.warn('[R2] Finalize manifest warning:', err));
        }

        const allOk = uploadedFiles.length === uploadTasks.length;
        if (allOk) {
            input.onStatus?.(`✓ Arsip R2 tersimpan (${uploadedFiles.length} file)`);
        } else if (uploadedFiles.length > 0) {
            input.onStatus?.(`⚠️ Arsip R2 tersimpan sebagian (${uploadedFiles.length}/${uploadTasks.length} file)`);
        } else {
            input.onStatus?.('⚠️ Gagal mengarsipkan file ke Cloudflare R2');
        }
        return uploadedFiles.length > 0;
    } finally {
        activeUploadCount = Math.max(0, activeUploadCount - 1);
        updateBeforeUnloadGuard();
    }
}

export type R2DownloadType = 'excel' | 'pdf-original' | 'pdf-result' | 'packing-list';

export interface R2DownloadEntry {
    url: string;
    filename: string;
    key: string;
}

export type R2BatchLinksMap = Record<R2DownloadType, R2DownloadEntry[]>;

export async function prefetchR2BatchLinks(params: {
    historyId: string;
    gudangId?: string | null;
    batchDate?: string | null;
    excelFilename?: string;
    pdfFilenames?: string[];
    user?: { username?: string; assigned_warehouses?: string[] } | null;
}): Promise<{ ok: boolean; links: R2BatchLinksMap } | null> {
    const baseUrl = getR2BrokerUrl();
    if (!baseUrl || !params.historyId) return null;

    const token = await ensureR2Session(params.user);
    if (!token) return null;

    const gudangId = resolveEffectiveGudangId(params.gudangId, params.user);
    const batchDate = resolveUtcBatchDate(params.batchDate);

    try {
        const res = await fetch(`${baseUrl}/batch-links`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                history_id: params.historyId,
                gudang_id: gudangId,
                batch_date: batchDate,
                excel_filename: params.excelFilename,
                pdf_filenames: params.pdfFilenames,
            }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { ok?: boolean; links?: R2BatchLinksMap };
        if (!data?.links) return null;
        return { ok: Boolean(data.ok), links: data.links };
    } catch {
        return null;
    }
}

export async function getR2DownloadLinks(params: {
    historyId: string;
    gudangId?: string | null;
    batchDate?: string | null;
    type: R2DownloadType;
    excelFilename?: string;
    pdfFilenames?: string[];
    user?: { username?: string; assigned_warehouses?: string[] } | null;
}): Promise<R2DownloadEntry[]> {
    const baseUrl = getR2BrokerUrl();
    if (!baseUrl || !params.historyId) return [];

    const token = await ensureR2Session(params.user);
    if (!token) return [];

    const gudangId = resolveEffectiveGudangId(params.gudangId, params.user);
    const batchDate = resolveUtcBatchDate(params.batchDate);

    try {
        const res = await fetch(`${baseUrl}/download-link`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                history_id: params.historyId,
                gudang_id: gudangId,
                batch_date: batchDate,
                type: params.type,
                excel_filename: params.excelFilename,
                pdf_filenames: params.pdfFilenames,
            }),
        });
        if (!res.ok) return [];
        const data = (await res.json()) as {
            ok?: boolean;
            urls?: Array<{ url: string; filename: string; key: string }>;
        };
        return Array.isArray(data.urls) ? data.urls : [];
    } catch {
        return [];
    }
}

export async function deleteR2Batch(params: {
    historyId: string;
    gudangId?: string | null;
    batchDate?: string | null;
    excelFilename?: string;
    pdfFilenames?: string[];
    user?: { username?: string; assigned_warehouses?: string[] } | null;
}): Promise<void> {
    const baseUrl = getR2BrokerUrl();
    if (!baseUrl || !params.historyId) return;

    const token = await ensureR2Session(params.user);
    if (!token) return;

    const gudangId = resolveEffectiveGudangId(params.gudangId, params.user);
    const batchDate = resolveUtcBatchDate(params.batchDate);

    try {
        await fetch(`${baseUrl}/batch`, {
            method: 'DELETE',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                history_id: params.historyId,
                gudang_id: gudangId,
                batch_date: batchDate,
                excel_filename: params.excelFilename,
                pdf_filenames: params.pdfFilenames,
            }),
        });
    } catch (err) {
        console.warn('[R2] Hapus arsip batch R2 gagal/dilewati:', err);
    }
}
