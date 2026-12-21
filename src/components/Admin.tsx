import React, { useState, useEffect, useRef } from 'react';
import {
    Settings,
    Lock,
    Unlock,
    Database,
    Layers,
    TrendingDown,
    Trash2,
    Bell,
    User,
    Users,
    Package,
    LayoutGrid,
    MessageSquare,
    Terminal,
    Wifi,
    CheckCircle2,
    UploadCloud,
    Copy,
    AlertTriangle,
    ArrowRight,
} from 'lucide-react';
import axios from 'axios';
import { API_CONFIG } from '../constants';
import { supabase } from '../supabaseClient';
import AdminSkuDatabase from './AdminSkuDatabase';
import AdminSkuGrouping from './AdminSkuGrouping';
import AdminSkuPriority from './AdminSkuPriority';
import AdminSkuBulky from './AdminSkuBulky';
import AdminSkuFormatting from './AdminSkuFormatting';
import AdminDataManager from './AdminDataManager';
import AdminToolkitFeatures from './AdminToolkitFeatures';
import AdminNotificationManager from './AdminNotificationManager';
import AdminUserManager from './AdminUserManager';
import AdminBarangKhusus from './AdminBarangKhusus';
import AdminSkuVip from './AdminSkuVip';
import AdminSkuVip10k from './AdminSkuVip10k';
import AdminSkuVip20k from './AdminSkuVip20k';
import AdminSkuVip50k from './AdminSkuVip50k';
import AdminLabelSettings from './AdminLabelSettings';
import AdminLabelPriority from './AdminLabelPriority';
import AdminRunningText from './AdminRunningText';
import { AdminMenuSettings } from './AdminMenuSettings';
import { SystemUpdateAdmin } from './SystemUpdateAdmin';
import SqlEditor from './SqlEditor';
import AdminNetworkDiagnostics from './AdminNetworkDiagnostics';
import AdminTableCleaner from './AdminTableCleaner';
import AdminFeatureAudit from './AdminFeatureAudit';
import AdminStaffManager from './AdminStaffManager';
import AdminSkuBundling from './AdminSkuBundling';
import AdminPdfHistoryExtractor from './AdminPdfHistoryExtractor';
import AdminPickerAccess from './AdminPickerAccess';
interface AdminProps {
    showToast?: (message: string) => void;
    user?: { role: string; username: string; tenant_id?: string; parent_account?: string; assigned_warehouses?: string[] } | null;
    activeWarehouseId?: string | null;
    onMenuSettingsChanged?: (menuOrder: string[], hiddenMenus: string[], skipPinMenus?: string[]) => void;
}

type AdminView = 'database' | 'grouping' | 'priority' | 'labelPriority' | 'bulky' | 'formatting' | 'labelSettings' | 'dataManager' | 'toolkitAccess' | 'menuSettings' | 'pickerAccess' | 'notifications' | 'userManager' | 'barangKhusus' | 'runningText' | 'sqlEditor' | 'networkDiagnostics' | 'skuVip' | 'skuVip10k' | 'skuVip20k' | 'skuVip50k' | 'tableCleaner' | 'featureAudit' | 'systemUpdate' | 'staffManager' | 'skuBundling' | 'pdfHistoryExtractor';

// Urutan SKU sekarang otomatis mengikuti ID dan rak, jadi panel prioritas manual dinonaktifkan.
const SKU_PRIORITY_ENABLED = false;

const Admin: React.FC<AdminProps> = ({ showToast, user, activeWarehouseId, onMenuSettingsChanged }) => {
    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [pin, setPin] = useState('');
    const [error, setError] = useState('');
    const [activeView, setActiveView] = useState<AdminView>('database');

    // Dev Mode Logic
    const [devMode, setDevMode] = useState(() => localStorage.getItem('global_devmode') === 'true');
    const devBufferRef = useRef('');

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const newBuffer = (devBufferRef.current + e.key).slice(-20); // Keep last 20 chars
            devBufferRef.current = newBuffer;
            if (newBuffer.toLowerCase().endsWith('devmode')) {
                // Only allow developers to toggle devmode
                if (user?.role === 'developer') {
                    const newState = !devMode;
                    setDevMode(newState);
                    localStorage.setItem('global_devmode', newState.toString());
                    showToast && showToast(newState ? 'Dev Mode: Fitur pengembang aktif' : 'Dev Mode: Fitur pengembang nonaktif');
                    devBufferRef.current = '';
                    // Trigger global sync for App.tsx if they share same storage
                    window.dispatchEvent(new Event('storage'));
                } else {
                    showToast && showToast('Akses ditolak. Mode ini hanya untuk Developer.');
                    devBufferRef.current = '';
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [user, devMode]);

    // Menu Categories
    const categories = [
        {
            title: 'Konten & database',
            items: [
                { id: 'database', label: 'Database SKU', icon: Database },
                { id: 'grouping', label: 'Grouping / Packing', icon: Layers },
                { id: 'priority', label: 'Atur Urutan Akhir', icon: TrendingDown, disabled: !SKU_PRIORITY_ENABLED, disabledNote: 'Nonaktif. Urutan SKU sekarang otomatis mengikuti ID dan rak.' },
                { id: 'labelPriority', label: 'Urutan Akhir Label', icon: TrendingDown },
                { id: 'bulky', label: 'SKU Besar (Bulky)', icon: Package },
                { id: 'formatting', label: 'Format Packing List', icon: Settings },
                { id: 'labelSettings', label: 'Format Label', icon: LayoutGrid },
                { id: 'skuBundling', label: 'Database SKU Bundling', icon: Package },
                { id: 'barangKhusus', label: 'Data Barang Khusus', icon: Database },
                { id: 'skuVip10k', label: 'SKU VIP (>10K)', icon: Database },
                { id: 'skuVip20k', label: 'SKU VIP (>20K)', icon: Database },
                { id: 'skuVip50k', label: 'SKU VIP (>50K)', icon: Database },
            ]
        },
        {
            title: 'Manajemen data',
            items: [
                { id: 'pdfHistoryExtractor', label: 'Salin Data & PDF Riwayat', icon: Copy },
                { id: 'sqlEditor', label: 'SQL Editor', icon: Terminal },
                { id: 'staffManager', label: 'Manajemen Staf', icon: Users },
                { id: 'featureAudit', label: 'Audit & Register Fitur', icon: CheckCircle2 },
                { id: 'dataManager', label: 'Kelola Data History', icon: Trash2 },
                { id: 'toolkitAccess', label: 'Kontrol Akses Toolkit', icon: Lock },
                { id: 'systemUpdate', label: 'Manajemen Update Sistem', icon: UploadCloud },
                ...(user?.role === 'developer' ? [
                    { id: 'menuSettings', label: 'Pengaturan Menu', icon: LayoutGrid },
                    { id: 'pickerAccess', label: 'Akses Pilih Picker', icon: Users },
                ] : [])
            ]
        },
        (devMode && user?.role === 'developer') ? {
            title: 'Developer tools',
            items: [
                { id: 'runningText', label: 'Running Text Shift', icon: MessageSquare },
                { id: 'notifications', label: 'Notifikasi Global', icon: Bell },
                { id: 'userManager', label: 'Manajemen User', icon: User },
                { id: 'networkDiagnostics', label: 'Network Diagnostics', icon: Wifi },
                { id: 'tableCleaner', label: 'Table Cleaner', icon: Trash2 },
            ]
        } : null
    ].filter(Boolean) as { title: string, items: { id: string, label: string, icon: any, disabled?: boolean, disabledNote?: string }[] }[];

    useEffect(() => {
        // Check session storage for existing auth
        const auth = sessionStorage.getItem('admin_auth');
        const loginTime = sessionStorage.getItem('admin_login_time');

        if (auth === 'true' && loginTime) {
            const timeDiff = Date.now() - parseInt(loginTime, 10);
            // 6 Hours = 21600000 ms
            if (timeDiff > 21600000) {
                // Session expired
                handleLogout();
                showToast && showToast('Sesi berakhir, silakan login kembali');
            } else {
                setIsAuthenticated(true);
            }
        } else {
            setIsAuthenticated(false);
        }
    }, [isAuthenticated]); // Re-check if auth state changes? No, basically on mount.

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        // PRIORITAS: Baca PIN dari Supabase (sumber kebenaran), backend hanya fallback
        try {
            // 1. Cek PIN dari tabel app_pins di Supabase
            const { data: pinData, error: pinError } = await supabase
                .from('app_pins')
                .select('pin')
                .eq('role', 'admin')
                .single();

            if (!pinError && pinData) {
                // Supabase berhasil — bandingkan PIN
                if (pinData.pin === pin) {
                    loginSuccess();
                } else {
                    setError('PIN salah');
                    if (showToast) showToast('PIN salah');
                }
                return; // selesai, tidak perlu cek backend
            }

            // Supabase gagal (tabel tidak ada, RLS, dll.) → coba backend
            console.warn('[Admin] Supabase PIN check failed, trying backend...', pinError?.message);
            await axios.post(`${API_CONFIG.BASE_URL}/admin/verify-pin`, { pin });
            loginSuccess();

        } catch (err: any) {
            const status = err.response?.status;
            if (status === 401) {
                setError('PIN salah');
                if (showToast) showToast('PIN salah');
            } else {
                console.error('[Admin] Login error:', err);
                setError('Login gagal. Pastikan koneksi internet aktif atau backend berjalan.');
                if (showToast) showToast('Gagal login. Periksa koneksi.');
            }
        }
    };

    const loginSuccess = () => {
        setIsAuthenticated(true);
        sessionStorage.setItem('admin_auth', 'true');
        sessionStorage.setItem('admin_login_time', Date.now().toString());
        if (showToast) showToast('Login Admin Berhasil');
    };

    const handleLogout = () => {
        setIsAuthenticated(false);
        sessionStorage.removeItem('admin_auth');
        setPin('');
    };

    const activeItemLabel = categories
        .flatMap(c => c.items)
        .find(i => i.id === activeView)?.label || 'Database SKU';

    if (!isAuthenticated) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[60vh] py-10">
                <div className="w-full max-w-md bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-8">
                    <div className="text-center mb-6">
                        <div className="mx-auto w-12 h-12 rounded-xl bg-blue-50 border border-blue-600/20 text-blue-600 grid place-items-center mb-4">
                            <Lock size={22} strokeWidth={1.5} aria-hidden="true" />
                        </div>
                        <span className="font-['IBM_Plex_Mono',monospace] inline-block text-[11px] font-medium px-2.5 py-0.5 rounded bg-[#F4F4F5] text-[#525252] border border-[#171717]/8 mb-2.5">
                            Autentikasi Admin
                        </span>
                        <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-[#171717]">Masuk Control Center</h1>
                        <p className="text-[13px] text-[#525252] mt-1 leading-relaxed">
                            Masukkan PIN 4 digit untuk mengelola database SKU, format label, dan konfigurasi sistem
                        </p>
                    </div>

                    <form onSubmit={handleLogin} className="space-y-4">
                        <div>
                            <input
                                type="password"
                                value={pin}
                                onChange={(e) => setPin(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        handleLogin(e as any);
                                    }
                                }}
                                className="w-full h-14 bg-[#FAFAFA] focus:bg-white border border-[#171717]/20 rounded-xl px-4 text-center text-[24px] font-['IBM_Plex_Mono',monospace] tracking-[0.5em] font-semibold text-[#171717] placeholder:text-[#A3A3A3] focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 outline-none transition-colors duration-150"
                                placeholder="••••"
                                maxLength={4}
                                autoFocus
                            />
                        </div>

                        {error && (
                            <div className="flex items-center justify-center gap-2 text-[#B91C1C] text-[13px] font-medium bg-[#FEF2F2] border border-[#DC2626]/20 py-2.5 px-3.5 rounded-lg">
                                <AlertTriangle size={15} strokeWidth={1.5} className="text-[#DC2626] shrink-0" aria-hidden="true" />
                                <span>{error}</span>
                            </div>
                        )}

                        <button
                            type="submit"
                            className="w-full h-11 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium text-[14px] transition-colors duration-150 inline-flex items-center justify-center gap-2 cursor-pointer"
                        >
                            <span>Masuk Admin</span>
                            <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6 pb-12">
            {/* Header Halaman */}
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2 border-b border-[#171717]/8">
                <div>
                    <div className="inline-flex items-center gap-2 mb-1.5">
                        <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20">
                            Control Center
                        </span>
                        <span className="font-['IBM_Plex_Mono',monospace] text-[11px] text-[#525252]">
                            {activeItemLabel}
                        </span>
                    </div>
                    <h1 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#171717]">
                        Admin &amp; Pengaturan
                    </h1>
                    <p className="mt-1 text-[14px] text-[#525252]">
                        Pusat kendali database SKU, aturan grouping, prioritas packing, format label, dan konfigurasi sistem
                    </p>
                </div>

                <button
                    type="button"
                    onClick={handleLogout}
                    className="h-9 px-3.5 rounded-lg border border-[#DC2626]/25 bg-white hover:bg-[#FEF2F2] text-[#B91C1C] text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 cursor-pointer self-start md:self-auto"
                >
                    <Unlock size={15} strokeWidth={1.5} aria-hidden="true" />
                    <span>Kunci admin</span>
                </button>
            </div>

            <div className="flex flex-col lg:flex-row gap-6 items-start">
                {/* Sidebar Navigation */}
                <aside className="w-full lg:w-[272px] shrink-0 flex flex-col gap-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto custom-scrollbar">
                    {categories.map((category, catIdx) => (
                        <div key={catIdx} className="bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-3 flex flex-col gap-1">
                            <h2 className="text-[12px] font-medium text-[#737373] px-2.5 pt-1 pb-1.5">
                                {category.title}
                            </h2>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-col gap-0.5">
                                {category.items.map((item) => {
                                    const isActive = activeView === item.id;
                                    const Icon = item.icon;
                                    if (item.disabled) {
                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                disabled
                                                title={item.disabledNote}
                                                className="h-9 text-left px-2.5 rounded-lg flex items-center gap-2.5 text-[13px] font-normal text-[#737373] cursor-not-allowed"
                                            >
                                                <Icon size={16} strokeWidth={1.5} className="shrink-0 text-[#737373]" aria-hidden="true" />
                                                <span className="truncate">{item.label}</span>
                                                <span className="ml-auto shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#F4F4F5] text-[#525252] border border-[#171717]/8">Nonaktif</span>
                                            </button>
                                        );
                                    }
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            onClick={() => setActiveView(item.id as AdminView)}
                                            className={`h-9 text-left px-2.5 rounded-lg flex items-center gap-2.5 text-[13px] transition-colors duration-150 cursor-pointer ${
                                                isActive
                                                    ? 'bg-blue-600 text-white font-medium'
                                                    : 'text-[#525252] hover:bg-[#F4F4F5] hover:text-[#171717] font-normal'
                                            }`}
                                        >
                                            <Icon size={16} strokeWidth={1.5} className={`shrink-0 ${isActive ? 'text-white' : 'text-[#737373]'}`} aria-hidden="true" />
                                            <span className="truncate">{item.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </aside>

                {/* Main Content Area */}
                <div className="flex-1 min-w-0 w-full bg-white border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] rounded-xl p-5 md:p-6 min-h-[600px]">
                    <div className={activeView === 'database' ? 'block' : 'hidden'}>
                        <AdminSkuDatabase showToast={showToast} user={user} externalWarehouseId={activeWarehouseId} />
                    </div>
                    <div className={activeView === 'grouping' ? 'block' : 'hidden'}>
                        <AdminSkuGrouping showToast={showToast} />
                    </div>
                    {SKU_PRIORITY_ENABLED && (
                        <div className={activeView === 'priority' ? 'block' : 'hidden'}>
                            <AdminSkuPriority showToast={showToast} activeWarehouseId={activeWarehouseId} user={user} />
                        </div>
                    )}
                    <div className={activeView === 'labelPriority' ? 'block' : 'hidden'}>
                        <AdminLabelPriority showToast={showToast} />
                    </div>
                    <div className={activeView === 'bulky' ? 'block' : 'hidden'}>
                        <AdminSkuBulky showToast={showToast} isActive={activeView === 'bulky'} />
                    </div>
                    <div className={activeView === 'formatting' ? 'block' : 'hidden'}>
                        <AdminSkuFormatting showToast={showToast} />
                    </div>
                    <div className={activeView === 'labelSettings' ? 'block' : 'hidden'}>
                        <AdminLabelSettings showToast={showToast} />
                    </div>
                    <div className={activeView === 'skuBundling' ? 'block' : 'hidden'}>
                        <AdminSkuBundling showToast={showToast} />
                    </div>
                    <div className={activeView === 'toolkitAccess' ? 'block' : 'hidden'}>
                        <AdminToolkitFeatures showToast={showToast} />
                    </div>
                    <div className={activeView === 'menuSettings' ? 'block' : 'hidden'}>
                        <AdminMenuSettings onSettingsChanged={onMenuSettingsChanged} />
                    </div>
                    {user?.role === 'developer' && (
                        <div className={activeView === 'pickerAccess' ? 'block' : 'hidden'}>
                            <AdminPickerAccess showToast={showToast} />
                        </div>
                    )}
                    <div className={activeView === 'pdfHistoryExtractor' ? 'block' : 'hidden'}>
                        <AdminPdfHistoryExtractor showToast={showToast} user={user} />
                    </div>
                    <div className={activeView === 'dataManager' ? 'block' : 'hidden'}>
                        <AdminDataManager showToast={showToast} user={user} />
                    </div>
                    <div className={activeView === 'networkDiagnostics' ? 'block' : 'hidden'}>
                        <AdminNetworkDiagnostics showToast={showToast} />
                    </div>
                    <div className={activeView === 'barangKhusus' ? 'block' : 'hidden'}>
                        <AdminBarangKhusus showToast={showToast} activeWarehouseId={activeWarehouseId} user={user} />
                    </div>
                    <div className={activeView === 'skuVip' ? 'block' : 'hidden'}>
                        <AdminSkuVip showToast={showToast} activeWarehouseId={activeWarehouseId} user={user} />
                    </div>
                    <div className={activeView === 'skuVip10k' ? 'block' : 'hidden'}>
                        <AdminSkuVip10k showToast={showToast} activeWarehouseId={activeWarehouseId} user={user} />
                    </div>
                    <div className={activeView === 'skuVip20k' ? 'block' : 'hidden'}>
                        <AdminSkuVip20k showToast={showToast} activeWarehouseId={activeWarehouseId} user={user} />
                    </div>
                    <div className={activeView === 'skuVip50k' ? 'block' : 'hidden'}>
                        <AdminSkuVip50k showToast={showToast} activeWarehouseId={activeWarehouseId} user={user} />
                    </div>
                    <div className={activeView === 'staffManager' ? 'block' : 'hidden'}>
                        <AdminStaffManager showToast={showToast} user={user} />
                    </div>
                    <div className={activeView === 'featureAudit' ? 'block' : 'hidden'}>
                        <AdminFeatureAudit showToast={showToast} />
                    </div>
                    <div className={activeView === 'systemUpdate' ? 'block' : 'hidden'}>
                        <SystemUpdateAdmin />
                    </div>

                    <div className={activeView === 'sqlEditor' ? 'block min-h-[700px]' : 'hidden'}>
                        <SqlEditor showToast={showToast} />
                    </div>

                    {/* Dev Mode Only Views */}
                    {devMode && (
                        <>
                            <div className={activeView === 'runningText' ? 'block' : 'hidden'}>
                                <AdminRunningText showToast={showToast} />
                            </div>
                            <div className={activeView === 'notifications' ? 'block' : 'hidden'}>
                                <AdminNotificationManager showToast={showToast} />
                            </div>
                            <div className={activeView === 'userManager' ? 'block' : 'hidden'}>
                                <AdminUserManager showToast={showToast} />
                            </div>
                            <div className={activeView === 'tableCleaner' ? 'block' : 'hidden'}>
                                <AdminTableCleaner showToast={showToast} />
                            </div>
                        </>
                    )}
                </div>

            </div>
        </div>
    );
};

export default Admin;
