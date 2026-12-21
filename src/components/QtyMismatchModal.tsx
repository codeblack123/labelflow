import React from 'react';
import { FiAlertTriangle, FiX, FiShield, FiInfo } from 'react-icons/fi';

export interface QtyMismatchItem {
    order_id: string;
    sku: string;
    excel_qty: number;
    pdf_qty: number | null;
    status?: string;
    reason?: string;
    page_index?: number | null;
}

interface QtyMismatchModalProps {
    isOpen: boolean;
    onClose: () => void;
    mismatches: QtyMismatchItem[];
    total: number;
    message?: string;
}

const QtyMismatchModal: React.FC<QtyMismatchModalProps> = ({
    isOpen,
    onClose,
    mismatches,
    total,
    message,
}) => {
    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full transform transition-all scale-100 p-6 relative border border-red-200">
                <button
                    onClick={onClose}
                    className="absolute top-4 right-4 text-slate-400 hover:text-slate-600 p-1 rounded-full hover:bg-slate-100 transition-colors"
                    aria-label="Tutup"
                >
                    <FiX className="w-5 h-5" />
                </button>

                <div className="flex flex-col items-center text-center mb-5">
                    <div className="w-14 h-14 bg-red-50 rounded-2xl flex items-center justify-center mb-3 ring-8 ring-red-50/60 text-red-500">
                        <FiShield className="w-7 h-7" />
                    </div>
                    <h3 className="text-lg font-bold text-slate-800">
                        Qty Excel Tidak Sesuai Label Asli
                    </h3>
                    <p className="text-slate-500 mt-1.5 text-xs sm:text-sm leading-relaxed px-2">
                        {message || (
                            <>
                                Ditemukan <span className="font-bold text-red-600">{total} item</span> yang qty di Excel
                                lebih besar daripada qty di label PDF asli. Proses dihentikan agar tidak terjadi
                                selisih barang.
                            </>
                        )}
                    </p>
                </div>

                <div className="bg-red-50/50 rounded-xl border border-red-200/80 mb-4 flex flex-col max-h-[280px]">
                    <div className="px-4 py-2.5 border-b border-red-200/80 bg-red-100/50 rounded-t-xl flex justify-between items-center">
                        <span className="text-[11px] font-bold text-red-800 uppercase tracking-wider">
                            Daftar Ketidaksesuaian Qty
                        </span>
                        <span className="text-[10px] font-semibold bg-red-200/80 text-red-900 px-2 py-0.5 rounded-full">
                            {total} item
                        </span>
                    </div>
                    <div className="overflow-y-auto p-2 divide-y divide-red-100/60 text-xs">
                        <div className="grid grid-cols-[1fr_1fr_56px_56px] gap-2 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-red-700/80">
                            <span>ID Pesanan</span>
                            <span>SKU</span>
                            <span className="text-right">Excel</span>
                            <span className="text-right">PDF</span>
                        </div>
                        {mismatches.map((item, idx) => (
                            <div
                                key={`${item.order_id}-${item.sku}-${idx}`}
                                className="grid grid-cols-[1fr_1fr_56px_56px] gap-2 px-3 py-2 hover:bg-red-100/40 rounded-lg transition-colors font-mono"
                            >
                                <span className="font-semibold text-slate-700 truncate" title={item.order_id}>
                                    {item.order_id || 'Unknown ID'}
                                </span>
                                <span className="text-slate-600 truncate" title={item.sku}>
                                    {item.sku || '-'}
                                </span>
                                <span className="text-right font-bold text-red-600">
                                    {item.excel_qty}
                                </span>
                                <span className="text-right font-bold text-slate-500">
                                    {item.pdf_qty === null || item.pdf_qty === undefined ? '-' : item.pdf_qty}
                                </span>
                            </div>
                        ))}
                        {mismatches.length < total && (
                            <div className="px-3 py-2 text-center text-[11px] text-slate-400 italic font-sans">
                                ... dan {total - mismatches.length} item lainnya
                            </div>
                        )}
                    </div>
                </div>

                <div className="bg-blue-50/70 border border-blue-200/80 rounded-xl p-3 mb-5 flex gap-2.5 items-start">
                    <FiInfo className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
                    <div className="text-[11px] text-blue-800 leading-relaxed">
                        <strong>Yang perlu dilakukan:</strong> periksa kembali file Excel Anda. Qty per SKU tidak boleh
                        melebihi qty pada label PDF resi asli. Setelah diperbaiki, unggah ulang file Excel dan PDF.
                    </div>
                </div>

                <button
                    type="button"
                    onClick={onClose}
                    className="w-full bg-slate-100 hover:bg-slate-200 text-slate-700 py-2.5 px-4 rounded-xl font-semibold text-xs transition-colors flex items-center justify-center gap-2"
                >
                    <FiAlertTriangle className="w-4 h-4" />
                    Tutup & Perbaiki Excel
                </button>
            </div>
        </div>
    );
};

export default QtyMismatchModal;
