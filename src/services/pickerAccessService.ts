import { supabase } from '../supabaseClient';

const PICKER_ACCESS_SETTINGS_KEY = 'picker_selector_allowed_warehouses';
const PICKER_ACCESS_CACHE_KEY = 'labelflow_picker_access_config';

export interface PickerAccessConfig {
  configured: boolean;
  allowedWarehouseIds: string[];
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

    writeCachedPickerAccessConfig(config);
    window.dispatchEvent(new CustomEvent<PickerAccessConfig>('labelflow-picker-access-change', { detail: config }));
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
  const onLocalEvent = (e: Event) => {
    const detail = (e as CustomEvent<PickerAccessConfig>).detail;
    if (detail) onChange(detail);
  };
  window.addEventListener('labelflow-picker-access-change', onLocalEvent);

  const channel = supabase
    .channel(`picker-access-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'app_settings',
        filter: `key=eq.${PICKER_ACCESS_SETTINGS_KEY}`,
      },
      () => {
        void fetchPickerAccessConfig().then(onChange);
      }
    )
    .subscribe();

  return () => {
    window.removeEventListener('labelflow-picker-access-change', onLocalEvent);
    supabase.removeChannel(channel);
  };
}
