import React, { useState, useEffect } from 'react';
import {
    Server,
    Globe,
    Database,
    Cpu,
    Lock,
    X,
    Shield,
    Palette,
    Sun,
    Moon,
    Check,
    RefreshCw,
} from 'lucide-react';
import { supabase } from '../supabaseClient';
import { THEMES, ThemeName, applyTheme, ColorMode, getSavedColorMode, applyColorMode } from '../utils/themeUtils';

interface SettingsProps {
    dbMode: 'cloud' | 'local';
    onDbModeChange: (mode: 'cloud' | 'local') => void;
    showToast: (message: string) => void;
    user: any;
    onUpdateUser: (newTheme: ThemeName) => void;
}

const Settings: React.FC<SettingsProps> = ({ dbMode, onDbModeChange, showToast, user, onUpdateUser }) => {
    const [pendingMode, setPendingMode] = useState<'cloud' | 'local' | null>(null);
    const [pinInput, setPinInput] = useState('');
    const [pinError, setPinError] = useState('');
    const [colorMode, setColorMode] = useState<ColorMode>(() => getSavedColorMode());

    useEffect(() => {
        const handleSync = (e: Event) => {
            const detail = (e as CustomEvent<ColorMode>).detail;
            if (detail === 'light' || detail === 'dark') {
                setColorMode(detail);
            }
        };
        window.addEventListener('colormodechange', handleSync);
        return () => window.removeEventListener('colormodechange', handleSync);
    }, []);

    const handleColorModeSelect = (nextMode: ColorMode) => {
        setColorMode(nextMode);
        applyColorMode(nextMode);
        showToast(nextMode === 'dark' ? 'Tema gelap diaktifkan' : 'Tema terang diaktifkan');
    };

    const VALID_PINS = ['1995', '1088'];

    const handleModeClick = (mode: 'cloud' | 'local') => {
        if (mode === dbMode) return;
        setPendingMode(mode);
        setPinInput('');
        setPinError('');
    };

    const [isUpdatingTheme, setIsUpdatingTheme] = useState(false);

    const handleThemeChange = async (themeName: ThemeName) => {
        if (isUpdatingTheme) return;
        setIsUpdatingTheme(true);

        applyTheme(themeName);
        onUpdateUser(themeName);

        try {
            if (user?.username) {
                const { error } = await supabase
                    .from('auth_users')
                    .update({ theme: themeName })
                    .eq('username', user.username);

                if (!error) {
                    showToast(`Aksen tema diubah ke ${themeName}`);
                } else {
                    showToast(`Aksen tema ${themeName} diterapkan`);
                }
            } else {
                showToast(`Aksen tema ${themeName} diterapkan`);
            }
        } catch (err) {
            console.error('Failed to change theme in DB:', err);
            showToast(`Aksen tema ${themeName} diterapkan`);
        } finally {
            setIsUpdatingTheme(false);
        }
    };

    const handlePinConfirm = (e: React.FormEvent) => {
        e.preventDefault();
        if (VALID_PINS.includes(pinInput)) {
            onDbModeChange(pendingMode!);
            showToast(`Mode database diubah ke ${pendingMode === 'cloud' ? 'Cloud (Supabase)' : 'Local (IndexedDB)'}`);
            setPendingMode(null);
            setPinInput('');
            setPinError('');
        } else {
            setPinError('PIN salah');
            setPinInput('');
        }
    };

    const handleCancel = () => {
        setPendingMode(null);
        setPinInput('');
        setPinError('');
    };

    const activeAccentTheme = user?.theme || (typeof window !== 'undefined' ? localStorage.getItem('app_theme') : null) || 'Biru Tua';

    return (
        <div className="space-y-6 pb-12">
            {/* PIN Confirmation Modal */}
            {pendingMode && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-[#171717]/40 backdrop-blur-sm p-4"
                    onClick={handleCancel}
                >
                    <div
                        className="bg-white rounded-2xl border border-[#171717]/12 shadow-[0_16px_40px_rgba(0,0,0,0.14)] w-full max-w-md overflow-hidden"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="px-6 py-4 border-b border-[#171717]/10 bg-[#FAFAFA] flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5">
                                <span className={`w-8 h-8 rounded-lg grid place-items-center ${pendingMode === 'cloud' ? 'bg-blue-50 text-blue-700 border border-blue-600/20' : 'bg-[#ECFDF5] text-[#15803D] border border-[#16A34A]/20'}`}>
                                    <Shield size={16} strokeWidth={1.5} aria-hidden="true" />
                                </span>
                                <div>
                                    <h3 className="text-[15px] font-semibold text-[#171717]">Konfirmasi ubah mode</h3>
                                    <p className="text-[12px] text-[#737373]">
                                        Beralih ke {pendingMode === 'cloud' ? 'Cloud (Supabase)' : 'Local (IndexedDB)'}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleCancel}
                                aria-label="Tutup"
                                className="w-8 h-8 rounded-lg hover:bg-[#F4F4F5] flex items-center justify-center text-[#737373] hover:text-[#171717] transition-colors duration-150 cursor-pointer"
                            >
                                <X size={16} strokeWidth={1.5} aria-hidden="true" />
                            </button>
                        </div>

                        <form onSubmit={handlePinConfirm} className="p-6 space-y-4">
                            <p className="text-[13px] text-[#525252] text-center">
                                Masukkan PIN keamanan 4 digit untuk mengonfirmasi perubahan mode database
                            </p>

                            <div>
                                <input
                                    type="password"
                                    value={pinInput}
                                    onChange={e => { setPinInput(e.target.value); setPinError(''); }}
                                    className="w-full h-14 bg-[#FAFAFA] focus:bg-white border border-[#171717]/20 rounded-xl px-4 text-center text-[24px] font-['IBM_Plex_Mono',monospace] tracking-[0.5em] font-semibold text-[#171717] placeholder:text-[#A3A3A3] focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 outline-none transition-colors duration-150"
                                    placeholder="••••"
                                    maxLength={4}
                                    autoFocus
                                />
                            </div>

                            {pinError && (
                                <div className="flex items-center justify-center gap-2 text-[#B91C1C] text-[13px] font-medium bg-[#FEF2F2] border border-[#DC2626]/20 py-2.5 rounded-lg">
                                    <X size={15} strokeWidth={1.5} aria-hidden="true" />
                                    <span>{pinError}</span>
                                </div>
                            )}

                            <div className="grid grid-cols-2 gap-3 pt-1">
                                <button
                                    type="button"
                                    onClick={handleCancel}
                                    className="h-10 rounded-lg text-[13px] font-medium text-[#171717] bg-white hover:bg-[#F4F4F5] border border-[#171717]/15 transition-colors duration-150 cursor-pointer"
                                >
                                    Batal
                                </button>
                                <button
                                    type="submit"
                                    disabled={pinInput.length === 0}
                                    className="h-10 rounded-lg text-[13px] font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer"
                                >
                                    <Lock size={14} strokeWidth={1.5} aria-hidden="true" />
                                    <span>Konfirmasi</span>
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Header Halaman */}
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2 border-b border-[#171717]/8">
                <div>
                    <span className="font-['IBM_Plex_Mono',monospace] inline-block text-[11px] font-medium px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-600/20 mb-2">
                        Preferensi
                    </span>
                    <h1 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#171717]">
                        Pengaturan Aplikasi
                    </h1>
                    <p className="mt-1 text-[14px] text-[#525252]">
                        Atur tema terang atau gelap, aksen warna antarmuka, dan mode penyimpanan database
                    </p>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Database Settings */}
                <section className="bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] overflow-hidden">
                    <div className="px-6 py-4 border-b border-[#171717]/8 bg-[#FAFAFA] flex items-center justify-between">
                        <h2 className="font-semibold text-[15px] text-[#171717] inline-flex items-center gap-2">
                            <Database size={16} strokeWidth={1.5} className="text-blue-600" aria-hidden="true" />
                            <span>Mode Database</span>
                        </h2>
                        <span className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-0.5 rounded border inline-flex items-center gap-1.5 ${
                            dbMode === 'cloud'
                                ? 'bg-blue-50 text-blue-700 border-blue-600/20'
                                : 'bg-[#ECFDF5] text-[#15803D] border-[#16A34A]/20'
                        }`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${dbMode === 'cloud' ? 'bg-blue-600' : 'bg-[#16A34A]'}`} />
                            <span>{dbMode === 'cloud' ? 'Cloud' : 'Local'}</span>
                        </span>
                    </div>
                    <div className="p-6 space-y-3">
                        <div
                            onClick={() => handleModeClick('cloud')}
                            className={`p-4 rounded-xl border transition-colors duration-150 cursor-pointer ${
                                dbMode === 'cloud'
                                    ? 'border-blue-600/40 bg-blue-50/60'
                                    : 'border-[#171717]/10 hover:border-[#171717]/25 hover:bg-[#FAFAFA]'
                            }`}
                        >
                            <div className="flex items-center gap-3.5">
                                <div className={`w-9 h-9 rounded-lg grid place-items-center shrink-0 ${
                                    dbMode === 'cloud'
                                        ? 'bg-blue-600 text-white'
                                        : 'bg-[#F4F4F5] text-[#525252]'
                                }`}>
                                    <Server size={17} strokeWidth={1.5} aria-hidden="true" />
                                </div>
                                <div className="flex-1 min-w-0">
                                    <h3 className="font-semibold text-[14px] text-[#171717]">Cloud Mode (Supabase)</h3>
                                    <p className="text-[12px] text-[#525252] mt-0.5 leading-relaxed">
                                        Prioritas sinkronisasi server real-time antar operator &amp; perangkat
                                    </p>
                                </div>
                                {dbMode === 'cloud' && (
                                    <span className="w-6 h-6 rounded-full bg-blue-600 text-white grid place-items-center shrink-0">
                                        <Globe size={13} strokeWidth={1.5} aria-hidden="true" />
                                    </span>
                                )}
                            </div>
                        </div>

                        <div
                            onClick={() => handleModeClick('local')}
                            className={`p-4 rounded-xl border transition-colors duration-150 cursor-pointer ${
                                dbMode === 'local'
                                    ? 'border-[#16A34A]/40 bg-[#ECFDF5]/60'
                                    : 'border-[#171717]/10 hover:border-[#171717]/25 hover:bg-[#FAFAFA]'
                            }`}
                        >
                            <div className="flex items-center gap-3.5">
                                <div className={`w-9 h-9 rounded-lg grid place-items-center shrink-0 ${
                                    dbMode === 'local'
                                        ? 'bg-[#16A34A] text-white'
                                        : 'bg-[#F4F4F5] text-[#525252]'
                                }`}>
                                    <Cpu size={17} strokeWidth={1.5} aria-hidden="true" />
                                </div>
                                <div className="flex-1 min-w-0">
                                    <h3 className="font-semibold text-[14px] text-[#171717]">Local Mode (IndexedDB)</h3>
                                    <p className="text-[12px] text-[#525252] mt-0.5 leading-relaxed">
                                        Simpan langsung di browser tanpa sinkronisasi cloud
                                    </p>
                                </div>
                                {dbMode === 'local' && (
                                    <span className="w-6 h-6 rounded-full bg-[#16A34A] text-white grid place-items-center shrink-0">
                                        <Database size={13} strokeWidth={1.5} aria-hidden="true" />
                                    </span>
                                )}
                            </div>
                        </div>

                        <div className="px-3.5 py-2.5 rounded-r-lg border-l-[3px] border-[#D97706] bg-[#FFFBEB]/80 flex items-start gap-2.5 text-[12px] text-[#78350F]">
                            <Lock size={14} strokeWidth={1.5} className="text-[#D97706] shrink-0 mt-0.5" aria-hidden="true" />
                            <span>
                                Pergantian mode database dilindungi PIN keamanan; mode Cloud tetap menyimpan backup lokal
                            </span>
                        </div>
                    </div>
                </section>

                {/* System Info */}
                <section className="bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] overflow-hidden flex flex-col justify-between">
                    <div>
                        <div className="px-6 py-4 border-b border-[#171717]/8 bg-[#FAFAFA]">
                            <h2 className="font-semibold text-[15px] text-[#171717] inline-flex items-center gap-2">
                                <Cpu size={16} strokeWidth={1.5} className="text-blue-600" aria-hidden="true" />
                                <span>Informasi Sistem</span>
                            </h2>
                        </div>
                        <div className="p-6 divide-y divide-[#171717]/8 text-[13px]">
                            <div className="flex justify-between items-center py-2.5">
                                <span className="text-[#525252]">Versi aplikasi</span>
                                <span className="font-['IBM_Plex_Mono',monospace] text-[12px] font-medium text-[#171717] bg-[#F4F4F5] px-2 py-0.5 rounded">v2.1.0-pro</span>
                            </div>
                            <div className="flex justify-between items-center py-2.5">
                                <span className="text-[#525252]">Status koneksi</span>
                                <span className="font-['IBM_Plex_Mono',monospace] inline-flex items-center gap-1.5 text-[12px] font-medium text-[#15803D]">
                                    <span className="w-1.5 h-1.5 bg-[#16A34A] rounded-full" />
                                    <span>Terhubung</span>
                                </span>
                            </div>
                            <div className="flex justify-between items-center py-2.5">
                                <span className="text-[#525252]">Waktu sesi</span>
                                <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] tabular-nums">{new Date().toLocaleTimeString('id-ID')}</span>
                            </div>
                            <div className="flex justify-between items-center py-2.5">
                                <span className="text-[#525252]">Lingkungan browser</span>
                                <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] truncate max-w-[160px]">{navigator.userAgent.split(' ')[0]}</span>
                            </div>
                        </div>
                    </div>

                    <div className="px-6 pb-6">
                        <button
                            type="button"
                            onClick={() => {
                                window.location.reload();
                                showToast('Memuat ulang aplikasi…');
                            }}
                            className="w-full h-10 px-4 bg-[#171717] hover:bg-[#2E2E2E] text-white text-[13px] font-medium rounded-lg transition-colors duration-150 inline-flex items-center justify-center gap-2 cursor-pointer"
                        >
                            <RefreshCw size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>Muat ulang &amp; bersihkan cache</span>
                        </button>
                    </div>
                </section>

                {/* Mode Tampilan (Terang / Gelap) + Aksen Warna */}
                <section className="bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] overflow-hidden md:col-span-2">
                    <div className="px-6 py-4 border-b border-[#171717]/8 bg-[#FAFAFA] flex flex-wrap items-center justify-between gap-4">
                        <div>
                            <h2 className="font-semibold text-[15px] text-[#171717] inline-flex items-center gap-2">
                                <Palette size={16} strokeWidth={1.5} className="text-blue-600" aria-hidden="true" />
                                <span>Tampilan &amp; Tema Warna</span>
                            </h2>
                            <p className="text-[12px] text-[#525252] mt-0.5">
                                Pilih mode Terang / Gelap untuk seluruh menu dan warna aksen gudang
                            </p>
                        </div>

                        {/* Segmented Light / Dark Switcher */}
                        <div className="inline-flex items-center p-1 rounded-lg border border-[#171717]/12 bg-[#F4F4F5] gap-1">
                            <button
                                type="button"
                                onClick={() => handleColorModeSelect('light')}
                                className={`h-8 px-3 rounded-md text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                                    colorMode === 'light'
                                        ? 'bg-white text-[#171717] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                                        : 'text-[#737373] hover:text-[#171717]'
                                }`}
                            >
                                <Sun size={15} strokeWidth={1.5} aria-hidden="true" />
                                <span>Terang</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => handleColorModeSelect('dark')}
                                className={`h-8 px-3 rounded-md text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer ${
                                    colorMode === 'dark'
                                        ? 'bg-blue-600 text-white'
                                        : 'text-[#737373] hover:text-[#171717]'
                                }`}
                            >
                                <Moon size={15} strokeWidth={1.5} aria-hidden="true" />
                                <span>Gelap</span>
                            </button>
                        </div>
                    </div>

                    <div className="p-6">
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                            {(Object.keys(THEMES) as ThemeName[]).map((themeName) => {
                                const rgb = THEMES[themeName][500];
                                const isActive = activeAccentTheme === themeName;

                                return (
                                    <button
                                        key={themeName}
                                        type="button"
                                        onClick={() => handleThemeChange(themeName)}
                                        disabled={isUpdatingTheme}
                                        className={`flex flex-col items-center justify-center gap-2.5 p-3.5 rounded-xl border transition-colors duration-150 cursor-pointer ${
                                            isActive
                                                ? 'border-blue-600 bg-blue-50/70 text-[#171717]'
                                                : 'border-[#171717]/12 bg-white hover:bg-[#FAFAFA] hover:border-[#171717]/25 text-[#525252]'
                                        }`}
                                    >
                                        <div
                                            className="w-9 h-9 rounded-lg relative overflow-hidden flex items-center justify-center shrink-0"
                                            style={{ backgroundColor: `rgb(${rgb})` }}
                                        >
                                            {isActive && (
                                                <Check size={16} strokeWidth={2} className="text-white" aria-hidden="true" />
                                            )}
                                        </div>
                                        <span className="text-[12px] font-medium text-center">
                                            {themeName}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </section>
            </div>
        </div>
    );
};

export default Settings;
