import React from 'react';
import { ProcessStatus } from '../types';

interface ProcessStatusProps {
  status: ProcessStatus;
  progress: number;
  error?: string;
}

const ProcessStatusView: React.FC<ProcessStatusProps> = ({ status, progress, error }) => {
  if (status === ProcessStatus.IDLE) return null;

  const isError = status === ProcessStatus.ERROR;

  return (
    <div className="mt-6 p-5 bg-white rounded-xl border border-[#171717]/10">
      <div className={`flex items-center justify-between ${isError ? '' : 'mb-3'}`}>
        <span className="text-[13px] font-medium text-[#171717]">
          {status === ProcessStatus.UPLOADING && 'Mengunggah file…'}
          {status === ProcessStatus.PROCESSING && 'Sedang menyesuaikan resi…'}
          {status === ProcessStatus.COMPLETED && 'Proses selesai'}
          {status === ProcessStatus.ERROR && 'Proses dihentikan'}
        </span>
        {!isError && (
          <span className="font-['IBM_Plex_Mono',monospace] text-[13px] font-medium text-[#171717] tabular-nums">
            {progress}%
          </span>
        )}
      </div>

      {/* Saat proses berhenti, angka persen hanya menimbulkan pertanyaan
          ("90% itu artinya berapa banyak yang sudah masuk?"). Bar dan angka
          disembunyikan, pesan penyebabnya yang ditampilkan. */}
      {!isError && (
        <div className="w-full bg-[#F4F4F5] rounded-md h-2 overflow-hidden">
          <div
            className="h-full rounded-md bg-blue-600"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {isError && (
        <p className="text-[13px] text-[#B91C1C] bg-[#FEF2F2] p-3 rounded-lg border border-[#DC2626]/20">
          {error || 'Gagal memproses file. Pastikan format file sesuai.'}
        </p>
      )}

      {status === ProcessStatus.PROCESSING && (
        <p className="mt-2 text-[12px] text-[#737373]">
          Jangan tutup halaman ini sampai proses selesai
        </p>
      )}
    </div>
  );
};

export default ProcessStatusView;
