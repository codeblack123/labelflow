import React, { useState, useRef, useEffect } from 'react';
import { User, LogOut, ChevronDown, Settings } from 'lucide-react';

interface ProfilMenuProps {
    user: {
        username: string;
        role: string;
        full_name?: string;
    } | null;
    onLogout: () => void;
    onMenuSelect: (menu: string) => void;
}

const ProfilMenu: React.FC<ProfilMenuProps> = ({ user, onLogout, onMenuSelect }) => {
    const [isOpen, setIsOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    // Tutup dropdown saat klik di luar menu
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, []);

    if (!user) return null;

    const displayName = user.full_name || user.username;
    const roleLabel = user.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1).toLowerCase() : '';

    return (
        <div className="relative z-50 ml-auto" ref={menuRef}>
            <button
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                aria-expanded={isOpen}
                aria-haspopup="menu"
                className="flex items-center gap-2 pl-1.5 pr-2 h-9 rounded-lg hover:bg-[#F4F4F5] transition-colors duration-150 cursor-pointer"
            >
                <div className="w-7 h-7 rounded-md bg-blue-600 flex items-center justify-center flex-shrink-0 text-white">
                    <User size={16} strokeWidth={1.5} aria-hidden="true" />
                </div>
                <div className="hidden sm:block text-left leading-tight">
                    <span className="block text-[13px] font-medium text-[#171717] max-w-[140px] truncate">
                        {displayName}
                    </span>
                    <span className="block text-[11px] text-[#737373]">
                        {roleLabel}
                    </span>
                </div>
                <ChevronDown
                    size={16}
                    strokeWidth={1.5}
                    className={`text-[#737373] transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                />
            </button>

            {isOpen && (
                <div
                    role="menu"
                    className="absolute right-0 mt-2 w-52 bg-white rounded-xl border border-[#171717]/10 shadow-[0_8px_24px_rgba(0,0,0,0.08)] overflow-hidden"
                >
                    <div className="px-4 py-3 border-b border-[#171717]/8 bg-[#FAFAFA]">
                        <p className="text-[13px] font-medium text-[#171717] truncate">{displayName}</p>
                        <p className="text-[12px] text-[#737373] truncate">{roleLabel}</p>
                    </div>

                    <div className="py-1">
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setIsOpen(false);
                                onMenuSelect('profil');
                            }}
                            className="w-full text-left px-4 py-2 text-[13px] text-[#525252] hover:bg-[#FAFAFA] hover:text-[#171717] flex items-center gap-2.5 transition-colors duration-150"
                        >
                            <User size={16} strokeWidth={1.5} className="text-[#737373]" aria-hidden="true" />
                            <span>Profil Saya</span>
                        </button>

                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setIsOpen(false);
                                onMenuSelect('settings');
                            }}
                            className="w-full text-left px-4 py-2 text-[13px] text-[#525252] hover:bg-[#FAFAFA] hover:text-[#171717] flex items-center gap-2.5 transition-colors duration-150"
                        >
                            <Settings size={16} strokeWidth={1.5} className="text-[#737373]" aria-hidden="true" />
                            <span>Pengaturan</span>
                        </button>
                    </div>

                    <div className="border-t border-[#171717]/8 py-1">
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setIsOpen(false);
                                onLogout();
                            }}
                            className="w-full text-left px-4 py-2 text-[13px] text-[#DC2626] hover:bg-[#FEF2F2] flex items-center gap-2.5 transition-colors duration-150"
                        >
                            <LogOut size={16} strokeWidth={1.5} aria-hidden="true" />
                            <span>Keluar</span>
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProfilMenu;
