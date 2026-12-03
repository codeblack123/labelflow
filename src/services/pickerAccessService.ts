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

function emitLocalAndTabBroadcast(config: PickerAccessConfig): void {
  writeCachedPickerAccessConfig(config);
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
  const ch = supabase.channel(`${PICKER_ACCESS_REALTIME_TOPIC}-tx-${Date.now()}`);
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
    void supabase.removeChannel(ch);
  }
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
  let lastSerialized = serializeConfig(getCachedPickerAccessConfig());

  const emitIfChanged = (nextRaw: PickerAccessConfig) => {
    const normalized = normalizeConfig(nextRaw);
    const nextSerialized = serializeConfig(normalized);
    if (nextSerialized === lastSerialized) return;
    lastSerialized = nextSerialized;
    writeCachedPickerAccessConfig(normalized);
    onChange(normalized);
  };

  const syncFromServer = () => {
    void fetchPickerAccessConfig().then(emitIfChanged);
  };

  const onLocalEvent = (e: Event) => {
    const detail = (e as CustomEvent<PickerAccessConfig>).detail;
    if (detail) emitIfChanged(detail);
  };
  window.addEventListener('labelflow-picker-access-change', onLocalEvent);

  const onStorageEvent = (e: StorageEvent) => {
    if (e.key !== PICKER_ACCESS_CACHE_KEY || !e.newValue) return;
    try {
      emitIfChanged(JSON.parse(e.newValue) as PickerAccessConfig);
    } catch {
      // Ignore malformed cache
    }
  };
  window.addEventListener('storage', onStorageEvent);

  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      bc = new BroadcastChannel(PICKER_ACCESS_BROADCAST_CHANNEL);
      bc.onmessage = (e: MessageEvent) => {
        if (e.data) emitIfChanged(e.data as PickerAccessConfig);
      };
    } catch {
      bc = null;
    }
  }

  const onFocusOrVisible = () => {
    if (document.visibilityState === 'visible') {
      syncFromServer();
    }
  };
  window.addEventListener('focus', syncFromServer);
  document.addEventListener('visibilitychange', onFocusOrVisible);

  const pollTimer = window.setInterval(syncFromServer, 15000);

  const pgChannel = supabase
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

  const broadcastChannel = supabase
    .channel(PICKER_ACCESS_REALTIME_TOPIC)
    .on('broadcast', { event: PICKER_ACCESS_REALTIME_EVENT }, (msg) => {
      if (msg?.payload) {
        emitIfChanged(msg.payload as PickerAccessConfig);
      } else {
        syncFromServer();
      }
    })
    .subscribe();

  return () => {
    window.removeEventListener('labelflow-picker-access-change', onLocalEvent);
    window.removeEventListener('storage', onStorageEvent);
    window.removeEventListener('focus', syncFromServer);
    document.removeEventListener('visibilitychange', onFocusOrVisible);
    window.clearInterval(pollTimer);
    if (bc) bc.close();
    void supabase.removeChannel(pgChannel);
    void supabase.removeChannel(broadcastChannel);
  };
}
