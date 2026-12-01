import React from 'react';
import { UploadedFile } from '../types';

interface FilePreviewTableProps {
  files: UploadedFile[];
}

const FilePreviewTable: React.FC<FilePreviewTableProps> = ({ files }) => {
  if (files.length === 0) return null;

  return (
    <div className="mt-6 bg-white rounded-xl border border-[#171717]/10 overflow-hidden">
      <div className="px-5 py-3.5 bg-[#FAFAFA] border-b border-[#171717]/8 flex items-baseline justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-[#171717]">Daftar PDF terpilih</h3>
        <span className="font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] tabular-nums">
          {files.length} file siap
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="bg-[#FAFAFA] text-[#525252] text-[12px] border-b border-[#171717]/8">
            <tr>
              <th className="px-5 py-2.5 font-medium">Nama file</th>
              <th className="px-5 py-2.5 font-medium">Ukuran</th>
              <th className="px-5 py-2.5 font-medium text-right">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#171717]/8">
            {files.map((file) => (
              <tr key={file.id} className="hover:bg-[#FAFAFA] transition-colors duration-150">
                <td className="px-5 py-2.5 text-[#171717] font-medium truncate max-w-xs">
                  {file.name}
                </td>
                <td className="px-5 py-2.5 font-['IBM_Plex_Mono',monospace] text-[12px] text-[#737373] tabular-nums">
                  {(file.size / 1024 / 1024).toFixed(2)} MB
                </td>
                <td className="px-5 py-2.5 text-right">
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-[12px] font-medium bg-[#ECFDF5] text-[#15803D]">
                    Siap
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default FilePreviewTable;
