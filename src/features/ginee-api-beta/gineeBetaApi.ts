/**
 * Klien HTTP untuk backend fitur "Ginee API Sync (Beta)".
 * Semua request diarahkan ke backend Python lokal (API_CONFIG.BASE_URL)
 * dengan prefix /api/ginee-v3.
 */

import { API_CONFIG } from '../../constants';
import type {
    DiagnoseResult,
    FetchLabelsResult,
    GineeStatus,
    IndexStatus,
    Job,
    LookupOrdersPayload,
    LookupOrdersResult,
    ManualLabelsResult,
    ProcessBatchesResult,
    SyncOrdersPayload,
    SyncOrdersResult,
} from './types';

export const gineeBetaBaseUrl = (): string => `${API_CONFIG.BASE_URL}/api/ginee-v3`;

/** Path relatif dari backend (mis. /api/ginee-v3/batches/...) menjadi URL absolut. */
export const absBetaUrl = (path: string): string =>
    /^https?:\/\//i.test(path) ? path : `${API_CONFIG.BASE_URL}${path}`;

async function parseError(resp: Response): Promise<string> {
    try {
        const data = await resp.json();
        if (data && typeof data.detail === 'string') return data.detail;
        if (data && data.detail) return JSON.stringify(data.detail);
    } catch {
        /* body bukan JSON */
    }
    return `HTTP ${resp.status} dari ${resp.url}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let resp: Response;
    try {
        resp = await fetch(`${gineeBetaBaseUrl()}${path}`, {
            ...init,
            headers: {
                'Content-Type': 'application/json',
                ...(init?.headers || {}),
            },
        });
    } catch (err: any) {
        throw new Error(
            `Tidak bisa menghubungi backend (${API_CONFIG.BASE_URL}). ` +
            `Pastikan server Python sudah berjalan. Detail: ${err?.message || err}`
        );
    }
    if (!resp.ok) {
        throw new Error(await parseError(resp));
    }
    return (await resp.json()) as T;
}

const post = <T>(path: string, body: unknown): Promise<T> =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const gineeBetaApi = {
    status: () => request<GineeStatus>('/status'),
    diagnose: (body: { date_from?: string; date_to?: string; status?: string; probe?: boolean }) =>
        post<DiagnoseResult>('/diagnose', body),
    syncOrders: (body: SyncOrdersPayload) => post<{ job_id: string }>('/sync-orders', body),
    lookupOrders: (body: LookupOrdersPayload) => post<{ job_id: string }>('/lookup-orders', body),
    fetchLabels: (body: {
        session_id: string;
        order_ids: string[];
        mode?: string;
        chunk_size?: number;
    }) => post<{ job_id: string }>('/fetch-labels', body),
    /**
     * Cetak label lewat SESI DASHBOARD Ginee (erp.ginee.com) — jalur order
     * Shopee yang ditolak Open API ("Printing does not support custom
     * templates"). Backend memakai token GINEE_DASHBOARD_TOKEN; hasilnya PDF
     * gabungan yang halamannya dicocokkan ke pesanan saat "Proses & Buat Batch".
     */
    dashboardLabels: (body: {
        session_id: string;
        order_ids: string[];
        mode?: string;
        chunk_size?: number;
    }) => post<{ job_id: string }>('/dashboard-labels', body),
    processBatches: (body: {
        session_id: string;
        order_ids: string[];
        batch_size: number;
        mode?: string;
    }) => post<{ job_id: string }>('/process-batches', body),
    /**
     * Upload PDF label yang dicetak manual dari dashboard Ginee (dipakai untuk
     * order yang ditolak API cetak Ginee, mis. semua order Shopee). Multipart,
     * jadi tidak memakai helper `request` yang memaksa Content-Type JSON.
     */
    uploadManualLabels: async (body: {
        session_id: string;
        file: File;
        order_ids?: string[];
        mode?: string;
    }): Promise<ManualLabelsResult> => {
        const form = new FormData();
        form.append('session_id', body.session_id);
        form.append('file', body.file);
        if (body.mode) form.append('mode', body.mode);
        if (body.order_ids && body.order_ids.length) {
            form.append('order_ids', JSON.stringify(body.order_ids));
        }
        let resp: Response;
        try {
            resp = await fetch(`${gineeBetaBaseUrl()}/manual-labels`, { method: 'POST', body: form });
        } catch (err: any) {
            throw new Error(
                `Tidak bisa menghubungi backend (${API_CONFIG.BASE_URL}). ` +
                `Pastikan server Python sudah berjalan. Detail: ${err?.message || err}`
            );
        }
        if (!resp.ok) throw new Error(await parseError(resp));
        return (await resp.json()) as ManualLabelsResult;
    },
    job: (jobId: string) => request<Job>(`/jobs/${encodeURIComponent(jobId)}`),
    indexStatus: () => request<IndexStatus>('/index/status'),
    indexRefresh: () => post<{ ok: boolean; queued?: boolean; message?: string }>('/index/refresh', {}),
    batchUrl: (sessionId: string, batchIndex: number, inline = false) =>
        `${gineeBetaBaseUrl()}/batches/${encodeURIComponent(sessionId)}/${batchIndex}${inline ? '?inline=1' : ''}`,
    zipUrl: (sessionId: string) =>
        `${gineeBetaBaseUrl()}/batches/${encodeURIComponent(sessionId)}/zip`,
};

export interface WaitJobOptions {
    intervalMs?: number;
    timeoutMs?: number;
    onUpdate?: (job: Job) => void;
    isCancelled?: () => boolean;
}

/** Polling GET /jobs/{id} sampai selesai / error / timeout. */
export async function waitForJob(jobId: string, opts: WaitJobOptions = {}): Promise<Job> {
    const interval = opts.intervalMs ?? 700;
    const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60 * 1000);
    // eslint-disable-next-line no-constant-condition
    while (true) {
        const job = await gineeBetaApi.job(jobId);
        opts.onUpdate?.(job);
        if (job.status === 'done' || job.status === 'error') return job;
        if (opts.isCancelled?.()) return job;
        if (Date.now() > deadline) throw new Error(`Proses ${jobId} melewati batas waktu.`);
        await new Promise((resolve) => setTimeout(resolve, interval));
    }
}

export type { SyncOrdersResult, FetchLabelsResult, ProcessBatchesResult, LookupOrdersResult };
