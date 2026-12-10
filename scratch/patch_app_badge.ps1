$ErrorActionPreference = 'Stop'
$p = 'src/App.tsx'
$c = Get-Content -Raw -LiteralPath $p

# 1) Import edit
$oldImport = "    getShiftLabel,`r`n    getTodayJakartaInfo,"
$newImport = "    getShiftLabel,`r`n    getBranchShifts,`r`n    isShiftlessBranch,`r`n    getTodayJakartaInfo,"
if ($c.Contains($oldImport)) {
    $c = $c.Replace($oldImport, $newImport)
    Write-Output 'IMPORT: replaced'
} elseif ($c.Contains($newImport)) {
    Write-Output 'IMPORT: already present'
} else {
    Write-Output 'IMPORT: PATTERN NOT FOUND'
}

# 2) Badge block edit
$oldBadge = @'
        return (
            <div>
                <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                    <label htmlFor={inputId} className={labelSizeClass}>
                        Nama picker / operator <span className="text-[#DC2626]">*</span>
                    </label>
                    <button
                        type="button"
                        onClick={() => setIsPickerModalOpen(true)}
                        title="Klik untuk memilih atau mengganti kunci shift pada PC ini"
                        className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${
                            lockedShift === 'akmal'
                                ? 'bg-[#f3f6ff] text-[#1f4fd8] border-[#1f4fd8]/25 hover:bg-[#eaf0ff]'
                                : lockedShift === 'rian'
                                ? 'bg-[#f0fdfa] text-[#0f766e] border-[#0f766e]/25 hover:bg-[#ccfbf1]/60'
                                : lockedShift === 'all'
                                ? 'bg-[#eef2ff] text-[#4338ca] border-[#4338ca]/25 hover:bg-[#e0e7ff]'
                                : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:bg-[#FEF3C7]'
                        }`}
                    >
                        <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full ${
                                lockedShift === 'akmal'
                                    ? 'bg-[#1f4fd8]'
                                    : lockedShift === 'rian'
                                    ? 'bg-[#0f766e]'
                                    : lockedShift === 'all'
                                    ? 'bg-[#4338ca]'
                                    : 'bg-[#d97706]'
                            }`}
                        />
                        <span>{shiftSummaryLabel}</span>
                    </button>
                </div>
'@

$newBadge = @'
        const shiftless = isShiftlessBranch();
        const activeShiftDef = lockedShift && lockedShift !== 'all'
            ? getBranchShifts().find((s) => s.key === lockedShift)
            : undefined;
        const shiftDotColor = activeShiftDef?.color ?? (lockedShift === 'all' ? '#4338ca' : '#d97706');

        return (
            <div>
                <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                    <label htmlFor={inputId} className={labelSizeClass}>
                        Nama picker / operator <span className="text-[#DC2626]">*</span>
                    </label>
                    {!shiftless && (
                        <button
                            type="button"
                            onClick={() => setIsPickerModalOpen(true)}
                            title="Klik untuk memilih atau mengganti kunci shift pada PC ini"
                            className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${
                                lockedShift === 'all'
                                    ? 'bg-[#eef2ff] text-[#4338ca] border-[#4338ca]/25 hover:bg-[#e0e7ff]'
                                    : activeShiftDef
                                    ? 'bg-[#f3f6ff] text-[#1f4fd8] border-[#1f4fd8]/25 hover:bg-[#eaf0ff]'
                                    : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:bg-[#FEF3C7]'
                            }`}
                        >
                            <span
                                aria-hidden="true"
                                className="w-1.5 h-1.5 rounded-full"
                                style={{ backgroundColor: shiftDotColor }}
                            />
                            <span>{shiftSummaryLabel}</span>
                        </button>
                    )}
                </div>
'@

# Normalize CRLF in the here-strings to match file
$oldBadge = $oldBadge -replace "`r`n", "`n"
$newBadge = $newBadge -replace "`r`n", "`n"
$cLf = $c -replace "`r`n", "`n"

if ($cLf.Contains($oldBadge)) {
    $cLf = $cLf.Replace($oldBadge, $newBadge)
    Write-Output 'BADGE: replaced'
} elseif ($cLf.Contains('const shiftless = isShiftlessBranch();')) {
    Write-Output 'BADGE: already present'
} else {
    Write-Output 'BADGE: PATTERN NOT FOUND'
}

# Write back with CRLF
$cOut = $cLf -replace "`n", "`r`n"
Set-Content -LiteralPath $p -Value $cOut -NoNewline -Encoding UTF8
Write-Output 'WRITE: done'
