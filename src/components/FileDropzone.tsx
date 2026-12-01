import React, { useState, useRef, DragEvent, useEffect } from 'react';
import { Check } from 'lucide-react';

interface FileDropzoneProps {
  label: string;
  accept: string;
  multiple?: boolean;
  onFilesSelected: (files: FileList | null) => void;
  selectedFileCount: number;
  icon: React.ReactNode;
  tone?: 'neutral' | 'emerald' | 'rose' | 'blue';
}

const TONE_STYLES = {
  neutral: {
    idleBorder: 'border-[#171717]/20 bg-[#FAFAFA] hover:bg-[#F4F4F5] hover:border-[#171717]/35',
    dragBorder: 'border-blue-600 bg-blue-50/60',
    filledBorder: 'border-[#16A34A]/45 bg-[#ECFDF5]/35 hover:bg-[#ECFDF5]/50',
    iconWell: 'bg-white border border-[#171717]/10 text-[#525252]',
  },
  emerald: {
    idleBorder: 'border-[#16A34A]/30 bg-[#F8FCF9] hover:bg-[#ECFDF5]/60 hover:border-[#16A34A]/55',
    dragBorder: 'border-[#16A34A] bg-[#ECFDF5]/80',
    filledBorder: 'border-[#16A34A]/55 bg-[#ECFDF5]/50 hover:bg-[#ECFDF5]/70',
    iconWell: 'bg-[#ECFDF5] border border-[#16A34A]/20 text-[#15803D]',
  },
  rose: {
    idleBorder: 'border-[#E11D48]/25 bg-[#FFF9FA] hover:bg-[#FFF1F2]/60 hover:border-[#E11D48]/50',
    dragBorder: 'border-[#E11D48] bg-[#FFF1F2]/80',
    filledBorder: 'border-[#16A34A]/55 bg-[#ECFDF5]/40 hover:bg-[#ECFDF5]/60',
    iconWell: 'bg-[#FFF1F2] border border-[#E11D48]/20 text-[#BE123C]',
  },
  blue: {
    idleBorder: 'border-blue-600/25 bg-blue-50/30 hover:bg-blue-50/60 hover:border-blue-600/50',
    dragBorder: 'border-blue-600 bg-blue-50/80',
    filledBorder: 'border-[#16A34A]/55 bg-[#ECFDF5]/40 hover:bg-[#ECFDF5]/60',
    iconWell: 'bg-blue-50 border border-blue-600/20 text-blue-700',
  },
} as const;

const FileDropzone: React.FC<FileDropzoneProps> = ({
  label,
  accept,
  multiple = false,
  onFilesSelected,
  selectedFileCount,
  icon,
  tone = 'neutral',
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = `file-upload-${label.replace(/\s+/g, '-').toLowerCase()}`;

  useEffect(() => {
    if (selectedFileCount === 0 && inputRef.current) {
      inputRef.current.value = '';
    }
  }, [selectedFileCount]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onFilesSelected(e.target.files);
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      const acceptTypes = accept.split(',').map(t => t.trim().toLowerCase());
      const filteredFiles = Array.from(files).filter(file => {
        const ext = '.' + file.name.split('.').pop()?.toLowerCase();
        const mime = file.type.toLowerCase();
        return acceptTypes.some(t => t === ext || t === mime || (t.includes('*') && mime.startsWith(t.replace('*', ''))));
      });

      if (filteredFiles.length > 0) {
        const dt = new DataTransfer();
        filteredFiles.forEach(file => dt.items.add(file));
        onFilesSelected(dt.files);
      }
    }
  };

  const toneStyle = TONE_STYLES[tone];

  return (
    <div className="flex flex-col w-full h-full">
      <div
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        className={`flex flex-col items-center justify-center w-full h-36 md:h-44 border border-dashed rounded-lg cursor-pointer transition-colors duration-150 touch-manipulation ${
          isDragging
            ? toneStyle.dragBorder
            : selectedFileCount > 0
              ? toneStyle.filledBorder
              : toneStyle.idleBorder
        }`}
      >
        <div className="flex flex-col items-center justify-center px-4 text-center">
          <div className={`w-11 h-11 rounded-lg grid place-items-center mb-3 ${toneStyle.iconWell}`}>
            {icon}
          </div>
          <p className="text-[13px] text-[#171717] font-semibold">{label}</p>
          <p className="mt-1 text-[12px] text-[#525252]">
            {isDragging ? 'Lepaskan file di sini' : 'Tarik file ke sini atau klik untuk memilih'}
          </p>
        </div>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          className="hidden"
          accept={accept}
          multiple={multiple}
          onChange={handleChange}
        />
      </div>

      <div className="min-h-[36px] mt-2">
        {selectedFileCount > 0 && (
          <div className="flex items-center gap-2 h-9 px-3 rounded-lg bg-[#ECFDF5] border border-[#16A34A]/20 text-[13px] font-medium text-[#15803D] font-['IBM_Plex_Mono',monospace] tabular-nums">
            <Check size={16} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
            <span>{selectedFileCount} file terpilih</span>
          </div>
        )}
      </div>
    </div>
  );
};

export default FileDropzone;
