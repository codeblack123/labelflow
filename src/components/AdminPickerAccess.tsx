import React, { useEffect, useState } from 'react';
import { Building2, Check, RefreshCw, Save, Users, AlertCircle } from 'lucide-react';
import { supabase } from '../supabaseClient';
import {
  fetchPickerAccessConfig,
  savePickerAccessConfig,
  subscribePickerAccessUpdates,
} from '../services/pickerAccessService';

interface WarehouseRow {
  id: string;
  name: string;
  code?: string | null;
}

interface AdminPickerAccessProps {
  showToast?: (message: string) => void;
}

const AdminPickerAccess: React.FC<AdminPickerAccessProps> = ({ showToast }) => {
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [allowedIds, setAllowedIds] = useState<string[]>([]);
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const loadData = async () => {
    setLoading(true);
    setStatusMsg(null);
    try {
      const [{ data: whData, error: whError }, cfg] = await Promise.all([
        supabase.from('warehouses').select('id, name').order('name'),
        fetchPickerAccessConfig(),
      ]);

      if (whError) {
        setStatusMsg({
          type: 'error',
          text: `Gagal memuat daftar gudang: ${whError.message}`,
        });
      }

      const list: WarehouseRow[] = Array.isArray(whData) ? whData : [];
      setWarehouses(list);
      setConfigured(cfg.configured);
      setAllowedIds(
        cfg.configured ? cfg.allowedWarehouseIds : list.map((w) => w.id)
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    const unsub = subscribePickerAccessUpdates((cfg) => {
      setConfigured(cfg.configured);
      if (cfg.configured) {
        setAllowedIds(cfg.allowedWarehouseIds);
      }
    });
    return () => unsub();
  }, []);

  const toggleWarehouse = (warehouseId: string) => {
    setAllowedIds((prev) =>
      prev.includes(warehouseId)
        ? prev.filter((id) => id !== warehouseId)
        : [...prev, warehouseId]
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await savePickerAccessConfig(allowedIds);
      if (!res.ok) {
        const msg = res.error || 'Gagal menyimpan pengaturan';
        setStatusMsg({ type: 'error', text: msg });
        showToast?.(`Gagal menyimpan: ${msg}`);
        return;
      }
      setConfigured(true);
      setStatusMsg({
        type: 'success',
        text: `Pengaturan disimpan · ${allowedIds.length} dari ${warehouses.length} gudang diizinkan memakai Pilih Picker`,
      });
      showToast?.('Pengaturan akses Pilih Picker per gudang disimpan');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#171717]/8">
        <div>
          <div className="flex items-center gap-2.5">
            <Users className="w-5 h-5 text-[#171717]" strokeWidth={1.5} />
            <h3 className="text-base font-medium text-[#171717]">
              Akses Pilih Picker per Gudang
            </h3>
            <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded bg-[#f4f4f5] text-[#525252] border border-[#171717]/10">
              Khusus Developer
            </span>
          </div>
          <p className="text-[13px] text-[#525252] mt-1.5 max-w-2xl">
            Atur gudang mana yang memakai fitur Pilih Picker, Kunci Shift, dan pengisian otomatis.
            Gudang yang tidak diizinkan otomatis memakai form input manual seperti awal.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="h-9 px-3 rounded-lg border border-[#171717]/15 bg-white hover:bg-[#fafafa] text-[#171717] text-[13px] font-medium inline-flex items-center gap-2 transition-colors duration-150 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 text-[#525252] ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
          <span>Muat ulang</span>
        </button>
      </div>

      {!configured && !loading && (
        <div className="rounded-lg border border-[#fde68a] bg-[#fffbeb] px-4 py-3 text-xs text-[#92400e] flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>
            Belum ada aturan tersimpan di database. Pilih gudang yang diinginkan lalu klik{' '}
            <strong className="font-medium">Simpan pengaturan</strong> agar pembatasan per gudang mulai berlaku.
          </span>
        </div>
      )}

      {statusMsg && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs flex items-center gap-2 ${
            statusMsg.type === 'success'
              ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#15803d]'
              : 'border-[#fecaca] bg-[#fef2f2] text-[#dc2626]'
          }`}
        >
          {statusMsg.type === 'success' ? (
            <Check className="w-4 h-4 shrink-0" strokeWidth={1.5} />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.5} />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Aksi cepat pilih semua / kosongkan */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-[#737373] tabular-nums">
          {allowedIds.length} dari {warehouses.length} gudang aktif memakai Pilih Picker
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAllowedIds(warehouses.map((w) => w.id))}
            disabled={loading || warehouses.length === 0}
            className="h-8 px-3 rounded-md border border-[#171717]/12 bg-white hover:bg-[#fafafa] text-xs font-medium text-[#525252] hover:text-[#171717] transition-colors duration-150 cursor-pointer disabled:opacity-50"
          >
            Izinkan semua
          </button>
          <button
            type="button"
            onClick={() => setAllowedIds([])}
            disabled={loading || warehouses.length === 0}
            className="h-8 px-3 rounded-md border border-[#171717]/12 bg-white hover:bg-[#fafafa] text-xs font-medium text-[#525252] hover:text-[#171717] transition-colors duration-150 cursor-pointer disabled:opacity-50"
          >
            Matikan semua (manual)
          </button>
        </div>
      </div>

      {/* Daftar gudang */}
      <div className="rounded-xl border border-[#171717]/12 bg-white overflow-hidden divide-y divide-[#171717]/8">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#737373]">Memuat daftar gudang…</div>
        ) : warehouses.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#737373]">
            Tidak ada data gudang ditemukan
          </div>
        ) : (
          warehouses.map((wh) => {
            const isAllowed = allowedIds.includes(wh.id);
            return (
              <div
                key={wh.id}
                onClick={() => toggleWarehouse(wh.id)}
                className="px-4 py-3.5 flex items-center justify-between gap-4 hover:bg-[#fafafa] transition-colors duration-150 cursor-pointer select-none"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-lg border grid place-items-center shrink-0 transition-colors duration-150 ${
                      isAllowed
                        ? 'bg-[#171717] border-[#171717] text-white'
                        : 'bg-[#f4f4f5] border-[#171717]/10 text-[#737373]'
                    }`}
                  >
                    <Building2 className="w-4 h-4" strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#171717] truncate">{wh.name}</p>
                    <p className="font-['IBM_Plex_Mono',monospace] text-[11px] text-[#737373] truncate mt-0.5">
                      {wh.id}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span
                    className={`text-xs font-medium px-2.5 py-1 rounded-md border ${
                      isAllowed
                        ? 'bg-[#f0fdf4] text-[#15803d] border-[#bbf7d0]'
                        : 'bg-[#f4f4f5] text-[#525252] border-[#171717]/10'
                    }`}
                  >
                    {isAllowed ? 'Pilih Picker aktif' : 'Input manual biasa'}
                  </span>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={isAllowed}
                    aria-label={`Izin Pilih Picker untuk ${wh.name}`}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors duration-150 flex items-center ${
                      isAllowed ? 'bg-[#171717]' : 'bg-[#171717]/20'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                        isAllowed ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Tombol Simpan */}
      <div className="flex justify-end pt-2">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || loading}
          className="h-10 px-5 rounded-lg bg-[#171717] hover:bg-[#262626] disabled:bg-[#e5e5e5] disabled:text-[#737373] text-white text-[13px] font-medium inline-flex items-center gap-2 transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed"
        >
          <Save className="w-4 h-4" strokeWidth={1.5} />
          <span>{saving ? 'Menyimpan…' : 'Simpan pengaturan'}</span>
        </button>
      </div>
    </div>
  );
};

export default AdminPickerAccess;
