import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { API_CONFIG } from '../constants';
import { FiRefreshCw, FiTerminal } from 'react-icons/fi';

const STEPS = [
    {
        num: '01',
        content: (
            <>
                Buka folder <span className="font-medium text-neutral-900 dark:text-neutral-100">Shipping Label Customizer</span> di komputer ini
            </>
        ),
    },
    {
        num: '02',
        content: (
            <>
                Jika baru pertama kali dipakai, jalankan{' '}
                <code className="px-1.5 py-0.5 rounded bg-white dark:bg-[#19191b] border border-neutral-200 dark:border-white/[0.1] font-mono text-[12px] text-neutral-800 dark:text-neutral-200">
                    install.bat
                </code>
            </>
        ),
    },
    {
        num: '03',
        content: (
            <>
                Klik dua kali{' '}
                <code className="px-1.5 py-0.5 rounded bg-white dark:bg-[#19191b] border border-neutral-200 dark:border-white/[0.1] font-mono text-[12px] text-neutral-800 dark:text-neutral-200">
                    start.bat
                </code>{' '}
                dan biarkan jendela terminal tetap terbuka
            </>
        ),
    },
];

const BackendHealthCheck: React.FC = () => {
    const [isBackendAlive, setIsBackendAlive] = useState<boolean>(true);
    const [isChecking, setIsChecking] = useState<boolean>(true);
    const [isRetrying, setIsRetrying] = useState<boolean>(false);

    const checkBackend = useCallback(async (manual = false) => {
        if (manual) setIsRetrying(true);
        try {
            // Ping the root endpoint to check if backend is running
            await axios.get(API_CONFIG.BASE_URL + '/', { timeout: 15000 });
            setIsBackendAlive(true);
        } catch (error: any) {
            // If it's a timeout (ECONNABORTED), the backend is likely just busy processing a large PDF, so we don't mark it dead.
            // We only mark it dead if it's a connection refused or network error.
            if (error.code === 'ECONNABORTED') {
                setIsBackendAlive(true);
            } else if (error.message === 'Network Error' || error.code === 'ERR_NETWORK') {
                setIsBackendAlive(false);
            } else {
                setIsBackendAlive(true);
            }
        } finally {
            setIsChecking(false);
            if (manual) setIsRetrying(false);
        }
    }, []);

    useEffect(() => {
        checkBackend();
        const interval = setInterval(() => checkBackend(), 10000);
        return () => clearInterval(interval);
    }, [checkBackend]);

    if (isChecking || isBackendAlive) {
        return null;
    }

    const endpointHost = API_CONFIG.BASE_URL.replace(/^https?:\/\//, '');

    return (
        <div
            className="fixed inset-0 z-[9999] bg-neutral-950/70 backdrop-blur-[2px] flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="backend-offline-title"
        >
            <div className="w-full max-w-[460px] bg-white dark:bg-[#19191b] border border-neutral-200 dark:border-white/[0.08] rounded-2xl shadow-lg dark:shadow-none overflow-hidden text-left">
                {/* Header */}
                <div className="px-6 pt-6 pb-4 border-b border-neutral-100 dark:border-white/[0.06]">
                    <div className="flex items-center justify-between gap-3 mb-3">
                        <div className="inline-flex items-center gap-2 text-neutral-500 dark:text-neutral-400">
                            <FiTerminal className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                            <span className="font-mono text-[12px] tracking-normal">{endpointHost}</span>
                        </div>
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-red-50 dark:bg-red-500/10 border border-red-200/80 dark:border-red-500/20 text-[11px] font-medium text-red-700 dark:text-red-400">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-600 dark:bg-red-400" />
                            Terputus
                        </span>
                    </div>

                    <h2
                        id="backend-offline-title"
                        className="text-[18px] font-semibold leading-snug text-neutral-900 dark:text-neutral-100"
                    >
                        Backend lokal belum aktif
                    </h2>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-neutral-600 dark:text-neutral-400">
                        Pemrosesan PDF label dan file Excel membutuhkan server Python lokal pada port ini.
                    </p>
                </div>

                {/* Steps */}
                <div className="px-6 py-4">
                    <p className="text-[12px] font-medium text-neutral-500 dark:text-neutral-400 mb-3">
                        Cara menjalankan
                    </p>
                    <div className="bg-[#FAFAFA] dark:bg-[#232325] border border-neutral-200/80 dark:border-white/[0.07] rounded-xl p-4 space-y-3">
                        {STEPS.map((step) => (
                            <div key={step.num} className="flex items-start gap-3 text-[13px] leading-relaxed">
                                <span className="font-mono text-[11px] font-medium tabular-nums text-neutral-400 dark:text-neutral-500 pt-0.5 shrink-0 w-5">
                                    {step.num}
                                </span>
                                <span className="text-neutral-700 dark:text-neutral-300">{step.content}</span>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Footer */}
                <div className="px-6 py-4 bg-neutral-50 dark:bg-[#141415] border-t border-neutral-100 dark:border-white/[0.06] flex items-center justify-between gap-4">
                    <span className="text-[12px] text-neutral-500 dark:text-neutral-400">
                        Menutup otomatis saat tersambung
                    </span>
                    <button
                        type="button"
                        onClick={() => checkBackend(true)}
                        disabled={isRetrying}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-[13px] font-medium bg-neutral-900 hover:bg-neutral-800 dark:bg-neutral-100 dark:hover:bg-white text-white dark:text-neutral-900 transition-colors active:scale-[0.98] disabled:opacity-60 cursor-pointer shrink-0"
                    >
                        <FiRefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                        {isRetrying ? 'Memeriksa' : 'Coba lagi'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default BackendHealthCheck;
