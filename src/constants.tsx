
import React from 'react';
import { FaFileExcel, FaFilePdf, FaCloudUploadAlt, FaCheck } from 'react-icons/fa';

/**
 * API CONFIGURATION
 * Auto-detect: Gunakan localhost di development, Railway di production.
 * 
 * Jika ingin paksa ke localhost: ganti isLocalhost = true
 * Jika ingin paksa ke production: ganti isLocalhost = false
 */
const isLocalhost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

// URL backend produksi. Bisa dioverride lewat VITE_API_BASE_URL saat build.
const PRODUCTION_API_BASE_URL =
  (import.meta as any).env?.VITE_API_BASE_URL ||
  'https://web-production-24c99.up.railway.app';

export const API_CONFIG = {
  // Otomatis pilih backend berdasarkan environment.
  // Di localhost pakai backend lokal, di domain produksi pakai URL Railway.
  BASE_URL: isLocalhost ? 'http://127.0.0.1:8001' : PRODUCTION_API_BASE_URL,
  PROCESS_LABELS_ENDPOINT: '/process-labels',
  R2_BROKER_URL:
    (import.meta as any).env?.VITE_R2_WORKER_URL ||
    'https://labelflow-r2-broker.jgilbeth92.workers.dev',
};

export const ICONS = {
  EXCEL: <FaFileExcel className="w-8 h-8 text-green-600" />,
  PDF: <FaFilePdf className="w-8 h-8 text-red-600" />,
  UPLOAD: <FaCloudUploadAlt className="w-10 h-10 text-slate-400" />,
  CHECK: <FaCheck className="w-4 h-4" />
};
