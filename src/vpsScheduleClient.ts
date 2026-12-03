import { createClient } from '@supabase/supabase-js';

const VPS_SCHEDULE_URL = 'https://light-specialty-cadillac-successful.trycloudflare.com';
const VPS_SCHEDULE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyAgCiAgICAicm9sZSI6ICJhbm9uIiwKICAgICJpc3MiOiAic3VwYWJhc2UtZGVtbyIsCiAgICAiaWF0IjogMTY0MTc2OTIwMCwKICAgICJleHAiOiAxNzk5NTM1NjAwCn0.dc_X5iR_VP_qT0zsiyj_I_OZ2T9FtRU2BBNWN8Bu4GE';

// Gunakan storage terpisah agar tidak bentrok dengan GoTrueClient utama Label Flow
const memoryStorage: Record<string, string> = {};
const isolatedStorage = {
  getItem: (key: string) => memoryStorage[key] ?? null,
  setItem: (key: string, value: string) => {
    memoryStorage[key] = value;
  },
  removeItem: (key: string) => {
    delete memoryStorage[key];
  },
};

export const vpsScheduleSupabase = createClient(VPS_SCHEDULE_URL, VPS_SCHEDULE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    storageKey: 'vps-schedule-auth-isolated',
    storage: isolatedStorage,
  },
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
});
