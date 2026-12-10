$ErrorActionPreference = 'Stop'
$p = 'src/App.tsx'
$raw = [System.IO.File]::ReadAllText($p)
$lines = $raw -split "`r`n"

# Locate the shiftSummaryLabel start (first line index containing the marker)
$startIdx = -1
for ($i = 0; $i -lt $lines.Length; $i++) {
    if ($lines[$i] -match 'const shiftSummaryLabel = lockedShift') { $startIdx = $i; break }
}
if ($startIdx -lt 0) { Write-Output 'START NOT FOUND'; exit 1 }

# Locate the end: the line '                    )}' after start, followed by '                </div>'
$endIdx = -1
for ($i = $startIdx; $i -lt [Math]::Min($startIdx + 80, $lines.Length); $i++) {
    if ($lines[$i] -eq '                    )}') { $endIdx = $i; break }
}
if ($endIdx -lt 0) { Write-Output 'END NOT FOUND'; exit 1 }

$dot = [char]0x00B7

$newBlock = @(
"        const shiftless = isShiftlessBranch();",
"        const activeShiftDef = lockedShift && lockedShift !== 'all'",
"            ? getBranchShifts().find((s) => s.key === lockedShift)",
"            : undefined;",
"        const shiftDotColor = activeShiftDef?.color ?? (lockedShift === 'all' ? '#4338ca' : '#d97706');",
"",
"        const shiftSummaryLabel = shiftless",
"            ? (isMatchedMeta",
"                ? (selectedPickerMeta.staffName + ' $dot ' + selectedPickerMeta.assignCount + 'x')",
"                : (pickerName.trim() || 'Pilih picker'))",
"            : lockedShift",
"                ? (getShiftLabel(lockedShift) + (isMatchedMeta ? (' $dot ' + selectedPickerMeta.assignCount + 'x') : ''))",
"                : isMatchedMeta",
"                    ? (selectedPickerMeta.shiftLabel + ' $dot ' + selectedPickerMeta.assignCount + 'x')",
"                    : 'Belum kunci shift';",
"",
"