/**
 * Gerbang PIN untuk halaman "Ginee API Sync (Beta)" — meniru autentikasi menu Admin
 * (`src/components/Admin.tsx`) sehingga PIN-nya otomatis SAMA dengan PIN Admin:
 *
 *   1. Cocokkan PIN ke tabel Supabase `app_pins` (role = 'admin') — sumber kebenaran.
 *   2. Bila Supabase gagal (tabel/RLS/offline) → fallback backend
 *      `POST /admin/verify-pin` (endpoint yang dipakai menu Admin).
 *   3. Sesi login disimpan di sessionStorage (`ginee_beta_auth`, `ginee_beta_login_time`)
 *      dan kedaluwarsa setelah 6 jam — sama seperti menu Admin.
 *
 * Selama belum terautentikasi, halaman Ginee (beserta panggilan API-nya) tidak dirender.
 */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Lock, Unlock } from 'lucide-react';
import axios from 'axios';
import { API_CONFIG } from '../../constants';
import { supabase } from '../../supabaseClient';

const AUTH_KEY = 'ginee_beta_auth';
const TIME_KEY = 'ginee_beta_login_time';
const SESSION_MS = 6 * 60 * 60 * 1000; // 6 jam, sama seperti menu Admin

export interface GineeBetaPinGateProps {
    showToast?: (message: string) => void;
    children: React.ReactNode;
}

/** Sesi masih berlaku? (kunci & umur sama dengan pemeriksaan menu Admin). */
const readSession = (): boolean => {
    if (typeof window === 'undefined') return false;
    const auth = sessionStorage.getItem(AUTH_KEY);
    const loginTime = sessionStorage.getItem(TIME_KEY);
    if (auth !== 'true' || !loginTime) return false;
    return Date.now() - parseInt(loginTime, 10) <= SESSION_MS;
};

export const GineeBetaPinGate: React.FC<GineeBetaPinGateProps> = ({ showToast, children }) => {
    const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => readSession());
    const [pin, setPin] = useState('');
    const [error, setError] = useState('');
    const [checking, setChecking] = useState(false);

    // Sesi yang habis saat halaman masih terbuka → kunci lagi (dicek tiap 1 menit).
    useEffect(() => {
        const timer = window.setInterval(() => {
            if (sessionStorage.getItem(AUTH_KEY) === 'true' && !readSession()) {
                sessionStorage.removeItem(AUTH_KEY);
                sessionStorage.removeItem(TIME_KEY);
                setPin('');
                setError('');
                setIsAuthenticated(false);
                if (showToast) showToast('Sesi berakhir, silakan masukkan PIN kembali');
            }
        }, 60000);
        return () => window.clearInterval(timer);
    }, [showToast]);

    const loginSuccess = () => {
        setIsAuthenticated(true);
        sessionStorage.setItem(AUTH_KEY, 'true');
        sessionStorage.setItem(TIME_KEY, Date.now().toString());
        setPin('');
        setError('');
        if (showToast) showToast('PIN benar, halaman Ginee API Sync terbuka');
    };

    const handleLogout = () => {
        setIsAuthenticated(false);
        sessionStorage.removeItem(AUTH_KEY);
        sessionStorage.removeItem(TIME_KEY);
        setPin('');
        setError('');
    };

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        if (checking) return;
        setError('');
        setChecking(true);

        // PRIORITAS: PIN dari Supabase (role 'admin' = PIN menu Admin), backend fallback.
        try {
            // 1. Cek PIN dari tabel app_pins di Supabase
            const { data: pinData, error: pinError } = await supabase
                .from('app_pins')
                .select('pin')
                .eq('role', 'admin')
                .single();

            if (!pinError && pinData) {
                if (pinData.pin === pin) {
                    loginSuccess();
                } else {
                    setError('PIN salah');
                    if (showToast) showToast('PIN salah');
                }
                return; // selesai, tidak perlu cek backend
            }

            // 2. Supabase gagal (tabel tidak ada, RLS, dll.) → coba backend
            console.warn('[GineeBeta] Supabase PIN check failed, trying backend...', pinError?.message);
            await axios.post(`${API_CONFIG.BASE_URL}/admin/verify-pin`, { pin });
            loginSuccess();
        } catch (err: any) {
            const status = err?.response?.status;
            if (status === 401) {
                setError('PIN salah');
                if (showToast) showToast('PIN salah');
            } else {
                console.error('[GineeBeta] Login error:', err);
                setError('Login gagal. Pastikan koneksi internet aktif atau backend berjalan.');
                if (showToast) showToast('Gagal login. Periksa koneksi.');
            }
        } finally {
            setChecking(false);
        }
    };

    if (!isAuthenticated) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[60vh] py-10">
                <div className="w-full max-w-md bg-white rounded-xl border border-[#171717]/12 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-8">
                    <div className="text-center mb-6">
                        <div className="mx-auto w-12 h-12 rounded-xl bg-blue-50 border border-blue-600/20 text-blue-600 grid place-items-center mb-4">
                            <Lock size={22} strokeWidth={1.5} aria-hidden="true" />
                        </div>
                        <span className="font-['IBM_Plex_Mono',monospace] inline-block text-[11px] font-medium px-2.5 py-0.5 rounded bg-[#F4F4F5] text-[#525252] border border-[#171717]/8 mb-2.5">
                            Autentikasi Ginee API Sync
                        </span>
                        <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-[#171717]">Halaman Terkunci</h1>
                        <p className="text-[13px] text-[#525252] mt-1 leading-relaxed">
                            Masukkan PIN 4 digit (PIN yang sama dengan menu Admin) untuk membuka
                            sinkronisasi pesanan &amp; cetak label Ginee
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
                                        void handleLogin(e as any);
                                    }
                                }}
                                className="w-full h-14 bg-[#FAFAFA] focus:bg-white border border-[#171717]/20 rounded-xl px-4 text-center text-[24px] font-['IBM_Plex_Mono',monospace] tracking-[0.5em] font-semibold text-[#171717] placeholder:text-[#A3A3A3] focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 outline-none transition-colors duration-150"
                                placeholder="••••"
                                maxLength={4}
                                inputMode="numeric"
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
                            disabled={checking}
                            className="w-full h-11 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-lg font-medium text-[14px] transition-colors duration-150 inline-flex items-center justify-center gap-2 cursor-pointer"
                        >
                            <span>{checking ? 'Memeriksa...' : 'Buka Halaman'}</span>
                            <ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    return (
        <>
            <div className="flex items-center justify-end gap-2 mb-2">
                <span className="font-['IBM_Plex_Mono',monospace] text-[11px] text-[#525252] inline-flex items-center gap-1.5">
                    <Lock size={13} strokeWidth={1.5} aria-hidden="true" /> Terkunci dengan PIN
                </span>
                <button
                    type="button"
                    onClick={handleLogout}
                    className="h-8 px-3 rounded-lg border border-[#DC2626]/25 bg-white hover:bg-[#FEF2F2] text-[#B91C1C] text-[12px] font-medium transition-colors duration-150 inline-flex items-center gap-1.5 cursor-pointer"
                >
                    <Unlock size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span>Kunci halaman</span>
                </button>
            </div>
            {children}
        </>
    );
};

export default GineeBetaPinGate;
