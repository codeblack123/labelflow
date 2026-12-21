
import React from 'react';
import { FaFileExcel, FaFilePdf, FaCloudUploadAlt, FaCheck } from 'react-icons/fa';

/**
 * API CONFIGURATION
 *
 * Arsitektur LabelFlow: frontend statis boleh dibuka dari domain mana pun
 * (mis. https://www.labelflow.my.id), tetapi backend yang dipakai SELALU
 * server Python lokal di PC operator itu sendiri (port 8001).
 *
 * Jadi jangan pernah mengarahkan build ke server cloud: setiap PC punya
 * main.py sendiri, dan data gudangnya ada di PC tersebut.
 *
 * Override hanya jika backend benar-benar dipindah ke host lain:
 * set VITE_API_BASE_URL saat build.
 */
const LOCAL_API_BASE_URL = 'http://127.0.0.1:8001';

export const API_CONFIG = {
  // Default: backend Python lokal di PC yang sedang membuka aplikasi.
  BASE_URL: (import.meta as any).env?.VITE_API_BASE_URL || LOCAL_API_BASE_URL,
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
