import { API_CONFIG } from '../constants';

interface GuardUser {
    username?: string;
    role?: string;
}

interface WarehouseOption {
    id: string;
    name: string;
}

interface GuardParams {
    activeWarehouseId: string | null;
    user: GuardUser | null;
    accessibleWarehouses?: WarehouseOption[];
    showToast: (message: string) => void;
}

/**
 * Validasi sebelum memproses label: memastikan gudang aktif valid dan
 * backend lokal (port 8001) sudah memakai main.py versi terbaru yang
 * mendukung isolasi database SKU per gudang (tidak mencampur Jakarta/Surabaya).
 */
export async function ensureWarehouseAndBackendReady({
    activeWarehouseId,
    user,
    accessibleWarehouses,
    showToast,
}: GuardParams): Promise<string | null> {
    const isDev = user?.role === 'developer' || user?.username?.toLowerCase() === 'developer';
    let effectiveGid = activeWarehouseId;

    if (!isDev && accessibleWarehouses && accessibleWarehouses.length > 0) {
        const isAllowed = effectiveGid && accessibleWarehouses.some(w => w.id === effectiveGid);
        if (!isAllowed) {
            effectiveGid = accessibleWarehouses[0].id;
        }
    }

    if (!effectiveGid) {
        showToast(
            isDev
                ? '⚠️ Pilih Gudang Aktif di bar atas sebelum memproses label.'
                : '❌ Gudang untuk akun ini belum terdeteksi. Silakan refresh halaman atau hubungi admin.'
        );
        return null;
    }

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(`${API_CONFIG.BASE_URL}/backend-version`, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (!res.ok) {
            showToast(
                '❌ Server backend lokal (main.py) di PC ini masih versi LAMA yang mencampur database Rak & SKU antar gudang. Update & restart backend (port 8001) terlebih dahulu!'
            );
            return null;
        }

        const info = await res.json();
        if (!info?.supports_warehouse_isolation) {
            showToast(
                '❌ Server backend lokal (main.py) belum mendukung isolasi gudang (wajib v1.0.8+). Update & restart backend terlebih dahulu!'
            );
            return null;
        }
    } catch {
        showToast('❌ Tidak dapat terhubung ke backend lokal (port 8001). Pastikan server Python sudah menyala.');
        return null;
    }

    return effectiveGid;
}

