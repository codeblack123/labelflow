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

    // Di localhost guard memanggil backend Python di PC itu sendiri (port 8001).
    // Di domain produksi guard memanggil backend Railway, jadi pesan dan batas
    // waktunya harus dibedakan agar tidak menyuruh operator menyalakan Python
    // padahal yang bermasalah adalah server produksi.
    const isLocalBackend = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(API_CONFIG.BASE_URL);
    const timeoutMs = isLocalBackend ? 3000 : 12000;

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        let res: Response;
        try {
            res = await fetch(`${API_CONFIG.BASE_URL}/backend-version`, { signal: controller.signal });
        } finally {
            clearTimeout(timeoutId);
        }

        if (!res.ok) {
            showToast(
                res.status >= 500
                    ? `❌ Server backend sedang bermasalah (HTTP ${res.status}). Coba lagi beberapa saat atau hubungi admin.`
                    : '❌ Server backend menolak permintaan verifikasi versi. Periksa konfigurasi backend.'
            );
            return null;
        }

        const info = await res.json();
        if (!info?.supports_warehouse_isolation) {
            showToast(
                isLocalBackend
                    ? '❌ Server backend lokal (main.py) belum mendukung isolasi gudang (wajib v1.0.8+). Update & restart backend terlebih dahulu!'
                    : '❌ Server backend produksi belum versi terbaru (wajib v1.0.8+). Hubungi admin untuk update backend.'
            );
            return null;
        }
    } catch {
        showToast(
            isLocalBackend
                ? '❌ Tidak dapat terhubung ke backend lokal (port 8001). Pastikan server Python sudah menyala di PC ini.'
                : '❌ Server backend produksi tidak merespons. Periksa koneksi internet, lalu coba lagi.'
        );
        return null;
    }

    return effectiveGid;
}

