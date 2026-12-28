/**
 * Pintu masuk tunggal folder fitur "Ginee API Sync (Beta)".
 *
 * Semua yang dibutuhkan aplikasi luar folder ini diekspor dari sini,
 * sehingga App.tsx cukup satu baris:
 *   import GineeApiSyncBeta from './features/ginee-api-beta';
 */

// Default = halaman yang sudah dibungkus gerbang PIN (PIN sama dengan menu Admin).
export { GineeApiSyncBetaGated as default, GineeApiSyncBetaGated } from './GineeApiSyncBetaGated';
export { GineeApiSyncBeta } from './GineeApiSyncBeta';
export type { GineeApiSyncBetaProps } from './GineeApiSyncBeta';
export { GineeBetaPinGate } from './GineeBetaPinGate';
export type { GineeBetaPinGateProps } from './GineeBetaPinGate';

export { gineeBetaApi, gineeBetaBaseUrl, absBetaUrl, waitForJob } from './gineeBetaApi';
export type { WaitJobOptions } from './gineeBetaApi';

export type {
    JobLevel,
    JobLog,
    Job,
    GineeStatus,
    DiagnoseResult,
    GineeOrderItem,
    GineeOrder,
    SyncOrdersResult,
    SyncOrdersPayload,
    FetchLabelsResult,
    BatchFile,
    ProcessBatchesResult,
} from './types';
