/**
 * Pintu masuk tunggal folder fitur "Ginee API Sync (Beta)".
 *
 * Semua yang dibutuhkan aplikasi luar folder ini diekspor dari sini,
 * sehingga App.tsx cukup satu baris:
 *   import GineeApiSyncBeta from './features/ginee-api-beta';
 */

export { GineeApiSyncBeta as default, GineeApiSyncBeta } from './GineeApiSyncBeta';
export type { GineeApiSyncBetaProps } from './GineeApiSyncBeta';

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
