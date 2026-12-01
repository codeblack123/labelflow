import React, { useState, useEffect } from 'react';
import {
    Wrench,
    Lock,
    Unlock,
    X,
    FileText,
    Trash2,
    ArrowRight,
    Scissors,
    CheckSquare,
    Code2,
    Table2,
    Layers,
    ChevronLeft,
    ChevronRight,
    SlidersHorizontal,
    AlertTriangle,
} from 'lucide-react';
import axios from 'axios';
import { API_CONFIG } from '../constants';
import { supabase } from '../supabaseClient';
import ToolkitAwbFilter from './ToolkitAwbFilter';
import ToolkitLabelSplitter from './ToolkitLabelSplitter';
import ToolkitLabelSplitterV2 from './ToolkitLabelSplitterV2';
import ToolkitLabelSplitterV3 from './ToolkitLabelSplitterV3';
import ToolkitExtractPesanan from './ToolkitExtractPesanan';
import ToolkitWmsCleaner from './ToolkitWmsCleaner';
import ToolkitOrderanKilat from './ToolkitOrderanKilat';
import ToolkitOrderanKilat10k from './ToolkitOrderanKilat10k';
import ToolkitOrderanKilat20k from './ToolkitOrderanKilat20k';
import ToolkitOrderanKilat50k from './ToolkitOrderanKilat50k';
import ToolkitGineeProcessor from './ToolkitGineeProcessor';
import ToolkitLabelSplitterV4 from './ToolkitLabelSplitterV4';
import ToolkitLabelSplitterV5 from './ToolkitLabelSplitterV5';
import ToolkitVerifyLabels from './ToolkitVerifyLabels';
import ToolkitPdfMerger from './ToolkitPdfMerger';
import ToolkitPackingList from './ToolkitPackingList';

interface ToolkitProps {
    showToast?: (message: string) => void;
    skipPin?: boolean;
    activeWarehouseId?: string | null;
    user?: any;
}


const TOOL_ITEMS = [
    { id: 'awb-cleaner', title: 'Filter AWB Duplikat', desc: 'Bersihkan data Excel dari resi duplikat atau data cancel berdasarkan list referensi', icon: Trash2, colorType: 'blue', type: 'default' },
    { id: 'label-splitter-v2', title: 'Bagi Rata Label V.2', badgeText: 'Satuan', badgeColor: 'text-[#BE123C]', desc: 'Bagi file PDF label panjang menjadi beberapa file kecil untuk tim packing', icon: Scissors, colorType: 'red', type: 'default' },
    { id: 'label-splitter-v3', title: 'Bagi Rata Label V.3', badgeText: 'Campur', badgeColor: 'text-indigo-700', desc: 'Bagi file PDF label panjang menjadi beberapa file kecil untuk tim packing', icon: Scissors, colorType: 'indigo', type: 'default' },
    { id: 'label-splitter-v4', title: 'Bagi Rata Label V.4', badgeText: 'Satuan', badgeColor: 'text-[#BE123C]', desc: 'Turunan V.2 untuk membagi file PDF berdasarkan prioritas satuan', icon: Scissors, colorType: 'rose', type: 'highlighted', isNew: true },
    { id: 'label-splitter-v5', title: 'Bagi Rata Label V.5', badgeText: 'Campur', badgeColor: 'text-teal-700', desc: 'Deteksi pola MSKU sama (3+ resi) ke batch khusus, sisanya bagi rata beban SKU', icon: Scissors, colorType: 'teal', type: 'highlighted', isNew: true },
    { id: 'extract-pesanan', title: 'Extract Pesanan', desc: 'Ambil nomor pesanan dari data Ginee dengan cepat', icon: FileText, colorType: 'indigo', type: 'default' },
    { id: 'wms-cleaner', title: 'Pembersih ID Paket', desc: 'Hapus karakter @ di depan atau belakang No. Pesanan agar data bersih', icon: Trash2, colorType: 'orange', type: 'default' },
    { id: 'ginee-processor', title: 'Ginee Data Processor', desc: 'Extract ID Pesanan dari file Excel Ginee (pretelan vs satuan)', icon: Table2, colorType: 'blue', type: 'default' },
    { id: 'verify', title: 'Verify Labels', badgeText: 'Baru', badgeType: 'pill', badgeColor: 'bg-[#0F766E]', desc: 'Cek silang dan sinkronisasi antara PDF asli, custom, dan data Excel', icon: CheckSquare, colorType: 'teal', type: 'default', isNew: true },
    { id: 'packing-list', title: 'Packing List Excel', badgeText: 'Baru', badgeType: 'pill', badgeColor: 'bg-[#15803D]', desc: 'Upload file Excel packing list untuk meninjau daftar barang dengan cepat', icon: Table2, colorType: 'emerald', type: 'default', isNew: true },
    { id: 'orderan-kilat-10k', title: 'Orderan Kilat', badgeText: 'VIP >10K', badgeColor: 'text-[#B45309]', desc: 'Filter Excel Ginee, khusus menyisakan pesanan dengan MSKU bernilai >10K', icon: FileText, colorType: 'amber', type: 'vip' },
    { id: 'orderan-kilat-20k', title: 'Orderan Kilat', badgeText: 'VIP >20K', badgeColor: 'text-purple-700', desc: 'Filter Excel Ginee, khusus menyisakan pesanan dengan MSKU bernilai >20K', icon: FileText, colorType: 'purple', type: 'vip' },
    { id: 'orderan-kilat-50k', title: 'Orderan Kilat', badgeText: 'VIP >50K', badgeColor: 'text-[#BE123C]', desc: 'Filter Excel Ginee, khusus menyisakan pesanan dengan MSKU bernilai >50K', icon: FileText, colorType: 'rose', type: 'vip' },
    { id: 'pdf-merger', title: 'Gabung Label Asli', badgeText: 'Baru', badgeType: 'pill', badgeColor: 'bg-blue-600', desc: 'Gabungkan 2 atau lebih file PDF resi asli menjadi satu file PDF utuh', icon: Layers, colorType: 'blue', type: 'default', isNew: true }
];

const getColorClasses = (color: string) => {
    switch (color) {
        case 'blue': return { borderActive: 'border-[#171717]/12 hover:border-blue-600/40', iconBg: 'bg-blue-50 border-blue-600/20', iconText: 'text-blue-700' };
        case 'emerald': return { borderActive: 'border-[#171717]/12 hover:border-[#16A34A]/45', iconBg: 'bg-[#ECFDF5] border-[#16A34A]/20', iconText: 'text-[#15803D]' };
        case 'red': return { borderActive: 'border-[#171717]/12 hover:border-[#E11D48]/40', iconBg: 'bg-[#FFF1F2] border-[#E11D48]/20', iconText: 'text-[#BE123C]' };
        case 'indigo': return { borderActive: 'border-[#171717]/12 hover:border-indigo-500/40', iconBg: 'bg-indigo-50 border-indigo-200', iconText: 'text-indigo-700' };
        case 'rose': return { borderActive: 'border-[#E11D48]/25 hover:border-[#E11D48]/50', iconBg: 'bg-[#FFF1F2] border-[#E11D48]/20', iconText: 'text-[#BE123C]' };
        case 'teal': return { borderActive: 'border-teal-600/25 hover:border-teal-600/50', iconBg: 'bg-teal-50 border-teal-200', iconText: 'text-teal-700' };
        case 'orange': return { borderActive: 'border-[#171717]/12 hover:border-orange-500/45', iconBg: 'bg-orange-50 border-orange-200', iconText: 'text-orange-700' };
        case 'amber': return { borderActive: 'border-[#D97706]/30 hover:border-[#D97706]/55', iconBg: 'bg-[#FFFBEB] border-[#D97706]/25', iconText: 'text-[#B45309]' };
        case 'purple': return { borderActive: 'border-purple-500/25 hover:border-purple-500/50', iconBg: 'bg-purple-50 border-purple-200', iconText: 'text-purple-700' };
        default: return { borderActive: 'border-[#171717]/12 hover:border-[#171717]/25', iconBg: 'bg-[#FAFAFA] border-[#171717]/10', iconText: 'text-[#525252]' };
    }
};

const Toolkit: React.FC<ToolkitProps> = ({ showToast, skipPin, activeWarehouseId, user }) => {

    const [isAuthenticated, setIsAuthenticated] = useState(() => {
        if (skipPin) return true;
        if (typeof window !== 'undefined') {
            try {
                const skips = localStorage.getItem('app_skip_pin_menus');
                if (skips) {
                    const parsed = JSON.parse(skips);
                    if (parsed.includes('toolkit')) return true;
                }
            } catch (e) {}
        }
        return false;
    });

    useEffect(() => {
        if (skipPin) {
            setIsAuthenticated(true);
            return;
        }
        try {
            const skips = localStorage.getItem('app_skip_pin_menus');
            if (skips && JSON.parse(skips).includes('toolkit')) {
                setIsAuthenticated(true);
            }
        } catch (e) {}
    }, [skipPin]);
    const [pin, setPin] = useState('');
    const [error, setError] = useState('');
    const [activeTool, setActiveTool] = useState<'awb-cleaner' | 'splitter' | 'label-splitter-v2' | 'label-splitter-v3' | 'label-splitter-v4' | 'label-splitter-v5' | 'extract-pesanan' | 'wms-cleaner' | 'ginee-processor' | 'verify' | 'pdf-merger' | 'packing-list' | 'orderan-kilat' | 'orderan-kilat-10k' | 'orderan-kilat-20k' | 'orderan-kilat-50k' | null>(null);
    const [lockedFeatures, setLockedFeatures] = useState<Set<string>>(new Set());
    const [devMode, setDevMode] = useState(false);

    
    const [isEditingOrder, setIsEditingOrder] = useState(false);
    const [toolOrder, setToolOrder] = useState<string[]>([]);
    const [isSavingOrder, setIsSavingOrder] = useState(false);
    const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

    useEffect(() => {
        const fetchOrder = async () => {
            try {
                const res = await axios.get(`${API_CONFIG.BASE_URL}/settings/toolkit-order`);
                if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                    // Filter out any invalid items
                    const validOrder = res.data.filter((id: string) => TOOL_ITEMS.some(t => t.id === id));
                    // Add any missing new items to the end
                    const missingItems = TOOL_ITEMS.filter(t => !validOrder.includes(t.id)).map(t => t.id);
                    const finalOrder = [...validOrder, ...missingItems];
                    setToolOrder(finalOrder);
                    localStorage.setItem('toolkit_tool_order', JSON.stringify(finalOrder));
                } else {
                    const defaultOrder = TOOL_ITEMS.map(t => t.id);
                    setToolOrder(defaultOrder);
                    localStorage.setItem('toolkit_tool_order', JSON.stringify(defaultOrder));
                }
            } catch (error) {
                console.error("Failed to fetch toolkit order", error);
                // Fallback to local storage
                const saved = localStorage.getItem('toolkit_tool_order');
                if (saved) {
                    try {
                        const parsed = JSON.parse(saved);
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            const validOrder = parsed.filter((id: string) => TOOL_ITEMS.some(t => t.id === id));
                            const missingItems = TOOL_ITEMS.filter(t => !validOrder.includes(t.id)).map(t => t.id);
                            setToolOrder([...validOrder, ...missingItems]);
                            return;
                        }
                    } catch (e) {}
                }
                setToolOrder(TOOL_ITEMS.map(t => t.id));
            }
        };
        fetchOrder();
    }, []);

    
    const handleDragStart = (e: React.DragEvent, index: number) => {
        if (!isEditingOrder) return;
        setDraggedIndex(index);
        // Set visual drag image
        if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            // Slight transparency on the dragged item
            setTimeout(() => {
                const element = e.target as HTMLElement;
                if (element && element.style) {
                    element.style.opacity = '0.4';
                }
            }, 0);
        }
    };

    const handleDragOver = (e: React.DragEvent, index: number) => {
        e.preventDefault(); // Necessary to allow dropping
        if (!isEditingOrder || draggedIndex === null || draggedIndex === index) return;
        
        // Reorder array on the fly
        const newOrder = [...toolOrder];
        const draggedItem = newOrder[draggedIndex];
        newOrder.splice(draggedIndex, 1);
        newOrder.splice(index, 0, draggedItem);
        
        setToolOrder(newOrder);
        setDraggedIndex(index); // Update the current position of the dragged item
    };

    const handleDragEnd = (e: React.DragEvent) => {
        if (!isEditingOrder) return;
        setDraggedIndex(null);
        const element = e.target as HTMLElement;
        if (element && element.style) {
            element.style.opacity = '1';
        }
        // Save to local storage for immediate fallback
        localStorage.setItem('toolkit_tool_order', JSON.stringify(toolOrder));
    };

    const moveItem = (index: number, direction: number) => {
        if (index + direction < 0 || index + direction >= toolOrder.length) return;
        const newOrder = [...toolOrder];
        const temp = newOrder[index];
        newOrder[index] = newOrder[index + direction];
        newOrder[index + direction] = temp;
        setToolOrder(newOrder);
        // Save to local storage for immediate fallback
        localStorage.setItem('toolkit_tool_order', JSON.stringify(newOrder));
    };

    const saveOrderToDatabase = async () => {
        if (isEditingOrder) { // If toggling off editing mode, save to DB
            setIsSavingOrder(true);
            try {
                await axios.post(`${API_CONFIG.BASE_URL}/settings/toolkit-order`, { order: toolOrder });
                showToast?.("Urutan berhasil disimpan ke server");
            } catch (error) {
                console.error("Failed to save toolkit order", error);
                showToast?.("Gagal menyimpan ke server, disimpan secara lokal");
            } finally {
                setIsSavingOrder(false);
            }
        }
        setIsEditingOrder(!isEditingOrder);
    };


    // Sync devMode when storage changes (e.g. toggled from Admin panel or global keydown)
    useEffect(() => {
        const handleStorageChange = () => {
            setDevMode(localStorage.getItem('global_devmode') === 'true');
        };
        window.addEventListener('storage', handleStorageChange);
        // Also listen for the custom app_toast event used when devMode is toggled
        const handleCustomStorage = () => {
            setDevMode(localStorage.getItem('global_devmode') === 'true');
        };
        // Poll every second for devMode changes (lightweight)
        const interval = setInterval(handleCustomStorage, 1000);
        return () => {
            window.removeEventListener('storage', handleStorageChange);
            clearInterval(interval);
        };
    }, []);

    // Fetch locked features from backend/Supabase
    useEffect(() => {
        const fetchLocks = async () => {
            try {
                const res = await axios.get(`${API_CONFIG.BASE_URL}/settings/toolkit-features`);
                const locked = new Set<string>(
                    (res.data || []).filter((f: any) => f.is_locked).map((f: any) => f.feature_key)
                );
                setLockedFeatures(locked);
            } catch (err) {
                console.warn('[Toolkit] Could not fetch feature locks, all features will be accessible.');
            }
        };
        if (isAuthenticated) fetchLocks();
    }, [isAuthenticated]);

    const openTool = (toolKey: any) => {
        if (lockedFeatures.has(toolKey)) {
            showToast?.('Fitur ini sedang dikunci oleh Admin');
            return;
        }
        setActiveTool(toolKey);
    };

    useEffect(() => {
        if (skipPin) {
            setIsAuthenticated(true);
            return;
        }
        try {
            const skips = localStorage.getItem('app_skip_pin_menus');
            if (skips && JSON.parse(skips).includes('toolkit')) {
                setIsAuthenticated(true);
                return;
            }
        } catch (e) {}

        const auth = sessionStorage.getItem('toolkit_auth');
        const loginTime = sessionStorage.getItem('toolkit_login_time');

        if (auth === 'true' && loginTime) {
            const timeDiff = Date.now() - parseInt(loginTime, 10);
            if (timeDiff > 21600000) {
                handleLogout();
                showToast && showToast('Sesi toolkit berakhir, silakan login kembali');
            } else {
                setIsAuthenticated(true);
            }
        } else {
            setIsAuthenticated(false);
        }
    }, [skipPin]);


    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        // Hybrid Authentication: Try backend first, fallback to Supabase
        try {
            // 1. Try backend (for localhost development)
            await axios.post(`${API_CONFIG.BASE_URL}/toolkit/verify-pin`, { pin });
            loginSuccess();
        } catch (backendErr: any) {
            // Backend failed (network error or 404)
            console.log('[Toolkit] Backend auth failed, trying Supabase fallback...');

            // 2. Fallback to Supabase (for Netlify production)
            try {
                const { data, error: supabaseError } = await supabase
                    .from('app_pins')
                    .select('pin')
                    .eq('role', 'toolkit')
                    .single();

                if (supabaseError) {
                    throw supabaseError;
                }

                if (['1995', '1088'].includes(pin)) { // Fallback PIN
                    loginSuccess();
                } else if (data && data.pin === pin) {
                    loginSuccess();
                } else {
                    setError('PIN Salah!');
                }
            } catch (supabaseErr: any) {
                console.error('[Toolkit] Supabase fallback failed:', supabaseErr);
                // Check if it's a 401 from backend vs table not found from supabase
                if (backendErr.response?.status === 401) {
                    setError('PIN Salah!');
                } else {
                    setError('Login gagal. Pastikan tabel app_pins ada di Supabase atau backend jalan.');
                }
            }
        }
    };

    const loginSuccess = () => {
        setIsAuthenticated(true);
        sessionStorage.setItem('toolkit_auth', 'true');
        sessionStorage.setItem('toolkit_login_time', Date.now().toString());
        if (showToast) showToast('Login Toolkit Berhasil');
    };

    const handleLogout = () => {
        setIsAuthenticated(false);
        sessionStorage.removeItem('toolkit_auth');
        setPin('');
    };

    const isSkipped = skipPin || (() => {
        try {
            const skips = localStorage.getItem('app_skip_pin_menus');
            return skips ? JSON.parse(skips).includes('toolkit') : false;
        } catch (e) {
            return false;
        }
    })();

    if (!isAuthenticated && !isSkipped) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[60vh] py-10">
                <div className="w-full max-w-md bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-8">
                    <div className="text-center mb-6">
                        <div className="mx-auto w-12 h-12 rounded-xl bg-blue-50 border border-blue-600/20 text-blue-600 grid place-items-center mb-4">
                            <Wrench size={22} strokeWidth={1.5} aria-hidden="true" />
                        </div>
                        <span className="font-['IBM_Plex_Mono',monospace] inline-block text-[11px] font-medium px-2.5 py-0.5 rounded bg-[#F4F4F5] text-[#525252] border border-[#171717]/8 mb-2.5">
                            Autentikasi Toolkit
                        </span>
                        <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-[#171717]">Masuk Toolkit Operasional</h1>
                        <p className="text-[13px] text-[#525252] mt-1 leading-relaxed">
                            Masukkan PIN 4 digit untuk membuka akses alat bantu operasional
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
                            <span>Masuk Toolkit</span>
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
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-2 border-b border-[#171717]/8">
                <div>
                    <div className="inline-flex items-center gap-2 mb-1.5">
                        <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20">
                            Alat Bantu
                        </span>
                        <span className="font-['IBM_Plex_Mono',monospace] text-[11px] text-[#525252] tabular-nums">
                            {TOOL_ITEMS.length} utilitas tersedia
                        </span>
                        {devMode && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-50 border border-purple-200 text-purple-700 rounded font-['IBM_Plex_Mono',monospace] text-[11px] font-medium">
                                <Code2 size={12} strokeWidth={1.5} aria-hidden="true" />
                                DevMode
                            </span>
                        )}
                    </div>
                    <h1 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#171717]">
                        Toolkit Operasional
                    </h1>
                    <p className="mt-1 text-[14px] text-[#525252]">
                        {activeTool
                            ? 'Jalankan utilitas pengolahan data di bawah, atau kembali ke daftar alat'
                            : 'Kumpulan utilitas filter resi, pemecah PDF label, penggabung resi, dan pengolahan data Excel'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {!activeTool && (
                        <button
                            type="button"
                            onClick={saveOrderToDatabase}
                            disabled={isSavingOrder}
                            className={`h-9 px-3.5 rounded-lg text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 cursor-pointer border ${
                                isEditingOrder
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white hover:bg-[#F4F4F5] text-[#171717] border-[#171717]/12 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                            }`}
                        >
                            <SlidersHorizontal size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>{isSavingOrder ? 'Menyimpan…' : (isEditingOrder ? 'Selesai mengatur' : 'Atur urutan')}</span>
                        </button>
                    )}

                    {activeTool && (
                        <button
                            type="button"
                            onClick={() => setActiveTool(null)}
                            className="h-9 px-3.5 rounded-lg border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] text-[#171717] text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)] cursor-pointer"
                        >
                            <ChevronLeft size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>Daftar alat</span>
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={handleLogout}
                        className="h-9 px-3.5 rounded-lg border border-[#DC2626]/25 bg-white hover:bg-[#FEF2F2] text-[#B91C1C] text-[13px] font-medium transition-colors duration-150 inline-flex items-center gap-2 cursor-pointer"
                    >
                        <Unlock size={15} strokeWidth={1.5} aria-hidden="true" />
                        <span>Kunci toolkit</span>
                    </button>
                </div>
            </div>

            {isEditingOrder && !activeTool && (
                <div className="rounded-xl bg-blue-50/70 border border-blue-600/20 px-4 py-3 text-[13px] text-[#1E3A8A] flex items-center justify-between gap-3">
                    <span>Mode atur urutan aktif. Geser kartu atau gunakan panah kiri/kanan pada kartu, lalu klik “Selesai mengatur”.</span>
                </div>
            )}

            {/* Active Tool View */}
            {activeTool === 'awb-cleaner' ? (
                <ToolkitAwbFilter showToast={showToast} />
            ) : activeTool === 'splitter' ? (
                <ToolkitLabelSplitter showToast={showToast} />
            ) : activeTool === 'label-splitter-v2' ? (
                <ToolkitLabelSplitterV2 showToast={showToast} />
            ) : activeTool === 'label-splitter-v3' ? (
                <ToolkitLabelSplitterV3 showToast={showToast} />
            ) : activeTool === 'label-splitter-v4' ? (
                <ToolkitLabelSplitterV4 showToast={showToast} />
            ) : activeTool === 'label-splitter-v5' ? (
                <ToolkitLabelSplitterV5 showToast={showToast} />
            ) : activeTool === 'extract-pesanan' ? (
                <ToolkitExtractPesanan />
            ) : activeTool === 'wms-cleaner' ? (
                <ToolkitWmsCleaner />
            ) : activeTool === 'orderan-kilat' ? (
                <ToolkitOrderanKilat showToast={showToast} />
            ) : activeTool === 'orderan-kilat-10k' ? (
                <ToolkitOrderanKilat10k showToast={showToast} />
            ) : activeTool === 'orderan-kilat-20k' ? (
                <ToolkitOrderanKilat20k showToast={showToast} />
            ) : activeTool === 'orderan-kilat-50k' ? (
                <ToolkitOrderanKilat50k showToast={showToast} />
            ) : activeTool === 'ginee-processor' ? (
                <ToolkitGineeProcessor />
            ) : activeTool === 'verify' ? (
                <ToolkitVerifyLabels showToast={showToast as any} />
            ) : activeTool === 'pdf-merger' ? (
                <ToolkitPdfMerger showToast={showToast} />
            ) : activeTool === 'packing-list' ? (
                <ToolkitPackingList showToast={showToast as any} activeWarehouseId={activeWarehouseId} user={user} />
            ) : (
                /* Tools Grid */
                <>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {toolOrder.map((id, index) => {
                            const item = TOOL_ITEMS.find(t => t.id === id);
                            if (!item) return null;
                            const isLocked = lockedFeatures.has(item.id);
                            const colors = getColorClasses(item.colorType);
                            const Icon = item.icon;

                            return (
                                <div
                                    key={item.id}
                                    draggable={isEditingOrder}
                                    onDragStart={(e) => handleDragStart(e, index)}
                                    onDragOver={(e) => handleDragOver(e, index)}
                                    onDragEnd={handleDragEnd}
                                    onClick={() => !isEditingOrder && openTool(item.id)}
                                    className={`p-5 rounded-xl border bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors duration-150 flex flex-col justify-between ${
                                        isEditingOrder
                                            ? 'border-blue-600/30 cursor-grab active:cursor-grabbing'
                                            : isLocked
                                                ? 'border-[#171717]/10 bg-[#FAFAFA] opacity-60 cursor-not-allowed shadow-none'
                                                : `cursor-pointer ${colors.borderActive}`
                                    }`}
                                >
                                    <div>
                                        <div className="flex items-center justify-between gap-3 mb-3.5">
                                            <div className={`w-10 h-10 rounded-lg border grid place-items-center shrink-0 ${colors.iconBg}`}>
                                                <Icon size={18} strokeWidth={1.5} className={colors.iconText} aria-hidden="true" />
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                {item.type === 'vip' && (
                                                    <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded bg-[#FFFBEB] text-[#B45309] border border-[#D97706]/25">
                                                        VIP
                                                    </span>
                                                )}
                                                {isLocked ? (
                                                    <span className="inline-flex items-center gap-1 font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded bg-[#F4F4F5] text-[#737373] border border-[#171717]/10">
                                                        <Lock size={11} strokeWidth={1.5} aria-hidden="true" />
                                                        Terkunci
                                                    </span>
                                                ) : (
                                                    item.badgeText && (
                                                        <span className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2 py-0.5 rounded border ${
                                                            item.badgeType === 'pill'
                                                                ? `${item.badgeColor} text-white border-transparent`
                                                                : 'bg-[#FAFAFA] border-[#171717]/10 ' + (item.badgeColor || 'text-[#525252]')
                                                        }`}>
                                                            {item.badgeText}
                                                        </span>
                                                    )
                                                )}
                                            </div>
                                        </div>

                                        <h2 className="font-semibold text-[#171717] text-[15px] leading-snug">
                                            {item.title}
                                        </h2>
                                        <p className="text-[13px] text-[#525252] mt-1.5 leading-relaxed">
                                            {item.desc}
                                        </p>
                                    </div>

                                    {isEditingOrder ? (
                                        <div className="mt-4 pt-3 border-t border-[#171717]/8 flex items-center justify-between text-[12px] text-[#525252]">
                                            <span className="font-['IBM_Plex_Mono',monospace] tabular-nums">Posisi #{index + 1}</span>
                                            <div className="flex items-center gap-1">
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); moveItem(index, -1); }}
                                                    disabled={index === 0}
                                                    aria-label="Geser mundur"
                                                    className="w-7 h-7 rounded border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] disabled:opacity-35 grid place-items-center cursor-pointer"
                                                >
                                                    <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); moveItem(index, 1); }}
                                                    disabled={index === toolOrder.length - 1}
                                                    aria-label="Geser maju"
                                                    className="w-7 h-7 rounded border border-[#171717]/12 bg-white hover:bg-[#F4F4F5] disabled:opacity-35 grid place-items-center cursor-pointer"
                                                >
                                                    <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className={`mt-4 pt-3 border-t border-[#171717]/8 flex items-center justify-between text-[13px] font-medium ${isLocked ? 'text-[#737373]' : colors.iconText}`}>
                                            <span>{isLocked ? 'Akses dibatasi' : 'Buka alat'}</span>
                                            <ArrowRight size={15} strokeWidth={1.5} aria-hidden="true" />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {/* Dev Mode Tools */}
                    {devMode && (
                        <div className="space-y-3 pt-4 border-t border-[#171717]/10">
                            <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-purple-700 bg-purple-50 px-2.5 py-1 rounded-md border border-purple-200 font-['IBM_Plex_Mono',monospace]">
                                <Code2 size={14} strokeWidth={1.5} aria-hidden="true" />
                                <span>DevTools</span>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                <div
                                    onClick={() => setActiveTool('label-splitter' as any)}
                                    className="bg-white p-5 rounded-xl border border-purple-200 hover:border-purple-400 shadow-[0_1px_3px_rgba(0,0,0,0.04)] cursor-pointer transition-colors duration-150 flex flex-col justify-between"
                                >
                                    <div>
                                        <div className="flex items-center justify-between mb-3.5">
                                            <div className="w-10 h-10 bg-purple-50 border border-purple-200 rounded-lg grid place-items-center text-purple-700">
                                                <Scissors size={18} strokeWidth={1.5} aria-hidden="true" />
                                            </div>
                                            <span className="font-['IBM_Plex_Mono',monospace] text-[11px] font-medium bg-purple-50 text-purple-700 border border-purple-200 px-2 py-0.5 rounded">
                                                DevMode
                                            </span>
                                        </div>
                                        <h2 className="font-semibold text-[#171717] text-[15px]">Bagi Rata Label V.1</h2>
                                        <p className="text-[13px] text-[#525252] mt-1.5 leading-relaxed">
                                            Bagi file PDF label panjang menjadi beberapa file kecil untuk tim packing
                                        </p>
                                    </div>
                                    <div className="mt-4 pt-3 border-t border-[#171717]/8 flex items-center justify-between text-[13px] font-medium text-purple-700">
                                        <span>Buka alat</span>
                                        <ArrowRight size={15} strokeWidth={1.5} aria-hidden="true" />
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

export default Toolkit;
