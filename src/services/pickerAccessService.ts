import { supabase } from '../supabaseClient';

const PICKER_ACCESS_SETTINGS_KEY = 'picker_selector_allowed_warehouses';
const PICKER_ACCESS_CACHE_KEY = 'labelflow_picker_access_config';
const PICKER_ACCESS_BROADCAST_CHANNEL = 'labelflow_picker_access';
const PICKER_ACCESS_REALTIME_TOPIC = 'labelflow-picker-access-broadcast';
const PICKER_ACCESS_REALTIME_EVENT = 'picker-access-updated';

export interface PickerAccessConfig {
  configured: boolean;
  allowedWarehouseIds: string[];
}

function serializeConfig(config: PickerAccessConfig): string {
  const sorted = [...config.allowedWarehouseIds].sort();
  return JSON.stringify({ configured: config.configured, allowedWarehouseIds: sorted });
}

function normalizeConfig(raw: unknown): PickerAccessConfig {
  if (!raw || typeof raw !== 'object') {
    return { configured: false, allowedWarehouseIds: [] };
  }
  const obj = raw as { configured?: unknown; allowedWarehouseIds?: unknown };
  return {
    configured: Boolean(obj.configured),
    allowedWarehouseIds: Array.isArray(obj.allowedWarehouseIds)
      ? Array.from(new Set(obj.allowedWarehouseIds.map((id) => String(id).trim()).filter(Boolean)))
      : [],
  };
}

const listeners = new Set<(cfg: PickerAccessConfig) => void>();
let lastKnownSerialized = serializeConfig(getCachedPickerAccessConfig());
let sharedPgChannel: ReturnType<typeof supabase.channel> | null = null;
let sharedBroadcastChannel: ReturnType<typeof supabase.channel> | null = null;
let sharedBroadcastReady = false;
let sharedTabBc: BroadcastChannel | null = null;
let sharedPollTimer: number | null = null;
let teardownSharedListeners: (() => void) | null = null;

function notifyAllListeners(nextRaw: PickerAccessConfig): void {
  const normalized = normalizeConfig(nextRaw);
  const nextSerialized = serializeConfig(normalized);
  if (nextSerialized === lastKnownSerialized) return;
  lastKnownSerialized = nextSerialized;
  writeCachedPickerAccessConfig(normalized);
  listeners.forEach((cb) => {
    try {
      cb(normalized);
    } catch {
      // Ignore individual listener errors
    }
  });
}

function syncFromServer(): void {
  void fetchPickerAccessConfig().then(notifyAllListeners);
}

function emitLocalAndTabBroadcast(config: PickerAccessConfig): void {
  notifyAllListeners(config);
  window.dispatchEvent(new CustomEvent<PickerAccessConfig>('labelflow-picker-access-change', { detail: config }));
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const bc = new BroadcastChannel(PICKER_ACCESS_BROADCAST_CHANNEL);
      bc.postMessage(config);
      bc.close();
    } catch {
      // Ignore BroadcastChannel errors
    }
  }
}

async function sendSupabaseBroadcast(config: PickerAccessConfig): Promise<void> {
  if (sharedBroadcastChannel && sharedBroadcastReady) {
    try {
      await sharedBroadcastChannel.send({
        type: 'broadcast',
        event: PICKER_ACCESS_REALTIME_EVENT,
        payload: config,
      });
      return;
    } catch {
      // Fall through to temporary channel
    }
  }

  const ch = supabase.channel(PICKER_ACCESS_REALTIME_TOPIC);
  try {
    await new Promise<void>((resolve) => {
      const timeout = window.setTimeout(resolve, 1500);
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          window.clearTimeout(timeout);
          resolve();
        }
      });
    });
    await ch.send({
      type: 'broadcast',
      event: PICKER_ACCESS_REALTIME_EVENT,
      payload: config,
    });
  } catch {
    // Fallback to postgres_changes / focus / polling sync
  } finally {
    if (listeners.size === 0) {
      void supabase.removeChannel(ch);
    }
  }
}

function startSharedRealtime(): void {
  if (teardownSharedListeners) return;

  const onLocalEvent = (e: Event) => {
    const detail = (e as CustomEvent<PickerAccessConfig>).detail;
    if (detail) notifyAllListeners(detail);
  };
  window.addEventListener('labelflow-picker-access-change', onLocalEvent);

  const onStorageEvent = (e: StorageEvent) => {
    if (e.key !== PICKER_ACCESS_CACHE_KEY || !e.newValue) return;
    try {
      notifyAllListeners(JSON.parse(e.newValue) as PickerAccessConfig);
    } catch {
      // Ignore malformed cache
    }
  };
  window.addEventListener('storage', onStorageEvent);

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      sharedTabBc = new BroadcastChannel(PICKER_ACCESS_BROADCAST_CHANNEL);
      sharedTabBc.onmessage = (e: MessageEvent) => {
        if (e.data) notifyAllListeners(e.data as PickerAccessConfig);
      };
    } catch {
      sharedTabBc = null;
    }
  }

  const onFocusOrVisible = () => {
    if (document.visibilityState === 'visible') {
      syncFromServer();
    }
  };
  window.addEventListener('focus', syncFromServer);
  document.addEventListener('visibilitychange', onFocusOrVisible);

  sharedPollTimer = window.setInterval(syncFromServer, 5000);

  sharedPgChannel = supabase
    .channel(`picker-access-pg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'app_settings',
        filter: `key=eq.${PICKER_ACCESS_SETTINGS_KEY}`,
      },
      () => {
        syncFromServer();
      }
    )
    .subscribe();

  sharedBroadcastReady = false;
  sharedBroadcastChannel = supabase
    .channel(PICKER_ACCESS_REALTIME_TOPIC)
    .on('broadcast', { event: PICKER_ACCESS_REALTIME_EVENT }, (msg) => {
      if (msg?.payload) {
        notifyAllListeners(msg.payload as PickerAccessConfig);
      } else {
        syncFromServer();
      }
    })
    .subscribe((status) => {
      sharedBroadcastReady = status === 'SUBSCRIBED';
    });

  teardownSharedListeners = () => {
    window.removeEventListener('labelflow-picker-access-change', onLocalEvent);
    window.removeEventListener('storage', onStorageEvent);
    window.removeEventListener('focus', syncFromServer);
    document.removeEventListener('visibilitychange', onFocusOrVisible);
    if (sharedPollTimer !== null) {
      window.clearInterval(sharedPollTimer);
      sharedPollTimer = null;
    }
    if (sharedTabBc) {
      sharedTabBc.close();
      sharedTabBc = null;
    }
    if (sharedPgChannel) {
      void supabase.removeChannel(sharedPgChannel);
      sharedPgChannel = null;
    }
    if (sharedBroadcastChannel) {
      void supabase.removeChannel(sharedBroadcastChannel);
      sharedBroadcastChannel = null;
    }
    sharedBroadcastReady = false;
    teardownSharedListeners = null;
  };
}

export function getCachedPickerAccessConfig(): PickerAccessConfig {
  try {
    const raw = localStorage.getItem(PICKER_ACCESS_CACHE_KEY);
    if (!raw) return { configured: false, allowedWarehouseIds: [] };
    const parsed = JSON.parse(raw) as { configured?: unknown; allowedWarehouseIds?: unknown };
    return {
      configured: Boolean(parsed.configured),
      allowedWarehouseIds: Array.isArray(parsed.allowedWarehouseIds)
        ? parsed.allowedWarehouseIds.map((id) => String(id))
        : [],
    };
  } catch {
    return { configured: false, allowedWarehouseIds: [] };
  }
}

function writeCachedPickerAccessConfig(config: PickerAccessConfig): void {
  try {
    localStorage.setItem(PICKER_ACCESS_CACHE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage errors
  }
}

function parseAppSettingsValue(rawValue: unknown): PickerAccessConfig {
  if (!rawValue) return { configured: false, allowedWarehouseIds: [] };
  try {
    const parsed =
      typeof rawValue === 'string'
        ? (JSON.parse(rawValue) as { allowedWarehouseIds?: unknown; warehouseIds?: unknown })
        : (rawValue as { allowedWarehouseIds?: unknown; warehouseIds?: unknown });
    const ids = Array.isArray(parsed?.allowedWarehouseIds)
      ? parsed.allowedWarehouseIds
      : Array.isArray(parsed?.warehouseIds)
      ? parsed.warehouseIds
      : Array.isArray(parsed)
      ? parsed
      : null;
    if (!ids) return { configured: false, allowedWarehouseIds: [] };
    return {
      configured: true,
      allowedWarehouseIds: ids.map((id) => String(id)).filter(Boolean),
    };
  } catch {
    return { configured: false, allowedWarehouseIds: [] };
  }
}

export async function fetchPickerAccessConfig(): Promise<PickerAccessConfig> {
  try {
    const { data, error } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PICKER_ACCESS_SETTINGS_KEY)
      .maybeSingle();

    if (error) {
      return getCachedPickerAccessConfig();
    }
    if (!data) {
      const defaultCfg: PickerAccessConfig = { configured: false, allowedWarehouseIds: [] };
      writeCachedPickerAccessConfig(defaultCfg);
      return defaultCfg;
    }

    const parsed = parseAppSettingsValue(data.value);
    writeCachedPickerAccessConfig(parsed);
    return parsed;
  } catch {
    return getCachedPickerAccessConfig();
  }
}

export async function savePickerAccessConfig(
  allowedWarehouseIds: string[]
): Promise<{ ok: boolean; config: PickerAccessConfig; error?: string }> {
  const uniqueIds = Array.from(new Set(allowedWarehouseIds.map((id) => String(id).trim()).filter(Boolean)));
  const config: PickerAccessConfig = {
    configured: true,
    allowedWarehouseIds: uniqueIds,
  };

  try {
    const { error } = await supabase.from('app_settings').upsert(
      {
        key: PICKER_ACCESS_SETTINGS_KEY,
        value: JSON.stringify({ allowedWarehouseIds: uniqueIds }),
        description: 'Daftar ID gudang yang diizinkan memakai fitur Pilih Picker & Kunci Shift',
      },
      { onConflict: 'key' }
    );

    if (error) {
      return { ok: false, config, error: error.message };
    }

    emitLocalAndTabBroadcast(config);
    void sendSupabaseBroadcast(config);
    return { ok: true, config };
  } catch (err: any) {
    return { ok: false, config, error: err?.message || 'Gagal menyimpan konfigurasi' };
  }
}

export function isPickerSelectorAllowedForWarehouse(
  config: PickerAccessConfig,
  warehouseId?: string | null
): boolean {
  if (!config.configured) return true;
  if (!warehouseId) return false;
  return config.allowedWarehouseIds.includes(warehouseId);
}

export function subscribePickerAccessUpdates(
  onChange: (cfg: PickerAccessConfig) => void
): () => void {
  listeners.add(onChange);
  startSharedRealtime();

  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && teardownSharedListeners) {
      teardownSharedListeners();
    }
  };
}
