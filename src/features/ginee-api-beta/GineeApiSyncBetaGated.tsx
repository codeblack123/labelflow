/**
 * Halaman "Ginee API Sync (Beta)" yang sudah dibungkus gerbang PIN
 * (`GineeBetaPinGate` — PIN sama dengan menu Admin).
 *
 * Diekspor sebagai default dari `index.ts`, jadi `App.tsx` tetap cukup satu baris:
 *   import GineeApiSyncBeta from './features/ginee-api-beta';
 */

import React from 'react';
import { GineeBetaPinGate } from './GineeBetaPinGate';
import { GineeApiSyncBeta } from './GineeApiSyncBeta';
import type { GineeApiSyncBetaProps } from './GineeApiSyncBeta';

export const GineeApiSyncBetaGated: React.FC<GineeApiSyncBetaProps> = (props) => (
    <GineeBetaPinGate showToast={props.showToast}>
        <GineeApiSyncBeta {...props} />
    </GineeBetaPinGate>
);

export default GineeApiSyncBetaGated;
