const fs = require('fs');
const path = 'src/App.tsx';

// Read raw bytes, decode UTF-8, normalize CRLF -> LF for matching
let raw = fs.readFileSync(path, 'utf8');
let src = raw.replace(/\r\n/g, '\n');
const original = src;

function replaceOnce(haystack, needle, replacement, label) {
  const n = needle.replace(/\r\n/g, '\n');
  const idx = haystack.indexOf(n);
  if (idx === -1) {
    console.log(`MISS: ${label}`);
    return haystack;
  }
  const count = haystack.split(n).length - 1;
  if (count !== 1) {
    console.log(`AMBIGUOUS (${count}): ${label}`);
    return haystack;
  }
  console.log(`OK: ${label}`);
  return haystack.slice(0, idx) + replacement + haystack.slice(idx + n.length);
}

const L = (...lines) => lines.join('\n');
const DOT = '\u00b7';

// 1) Import additions
src = replaceOnce(
  src,
  L(
    "    getShiftLabel,",
    "    getTodayJakartaInfo,"
  ),
  L(
    "    getShiftLabel,",
    "    getBranchShifts,",
    "    isShiftlessBranch,",
    "    getTodayJakartaInfo,"
  ),
  'import'
);

// 2) shiftSummaryLabel -> shiftless-aware + dynamic color vars
src = replaceOnce(
  src,
  L(
    "        const shiftSummaryLabel = lockedShift",
    "            ? `${getShiftLabel(lockedShift)}${isMatchedMeta ? ` " + DOT + " ${selectedPickerMeta.assignCount}x` : ''}`",
    "            : isMatchedMeta",
    "                ? `${selectedPickerMeta.shiftLabel} " + DOT + " ${selectedPickerMeta.assignCount}x`",
    "                : 'Belum kunci shift';"
  ),
  L(
    "        const shiftless = isShiftlessBranch();",
    "        const activeShiftDef = lockedShift && lockedShift !== 'all'",
    "            ? getBranchShifts().find((s) => s.key === lockedShift)",
    "            : undefined;",
    "        const shiftDotColor = activeShiftDef?.color ?? (lockedShift === 'all' ? '#4338ca' : '#d97706');",
    "",
    "        const shiftSummaryLabel = shiftless",
    "            ? (isMatchedMeta",
    "                ? `${selectedPickerMeta.staffName} " + DOT + " ${selectedPickerMeta.assignCount}x`",
    "                : pickerName.trim() || 'Pilih picker')",
    "            : lockedShift",
    "                ? `${getShiftLabel(lockedShift)}${isMatchedMeta ? ` " + DOT + " ${selectedPickerMeta.assignCount}x` : ''}`",
    "                : isMatchedMeta",
    "                    ? `${selectedPickerMeta.shiftLabel} " + DOT + " ${selectedPickerMeta.assignCount}x`",
    "                    : 'Belum kunci shift';"
  ),
  'shiftSummaryLabel'
);

// 3) Badge className -> dynamic
src = replaceOnce(
  src,
  L(
    "                        className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${",
    "                            lockedShift === 'akmal'",
    "                                ? 'bg-[#f3f6ff] text-[#1f4fd8] border-[#1f4fd8]/25 hover:bg-[#eaf0ff]'",
    "                                : lockedShift === 'rian'",
    "                                ? 'bg-[#f0fdfa] text-[#0f766e] border-[#0f766e]/25 hover:bg-[#ccfbf1]/60'",
    "                                : lockedShift === 'all'",
    "                                ? 'bg-[#eef2ff] text-[#4338ca] border-[#4338ca]/25 hover:bg-[#e0e7ff]'",
    "                                : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:bg-[#FEF3C7]'",
    "                        }`}"
  ),
  L(
    "                        className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${",
    "                            lockedShift === 'all'",
    "                                ? 'bg-[#eef2ff] text-[#4338ca] border-[#4338ca]/25 hover:bg-[#e0e7ff]'",
    "                                : activeShiftDef",
    "                                ? 'bg-[#f3f6ff] text-[#1f4fd8] border-[#1f4fd8]/25 hover:bg-[#eaf0ff]'",
    "                                : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:bg-[#FEF3C7]'",
    "                        }`}"
  ),
  'badgeClassName'
);

// 4) Badge dot -> dynamic inline color
src = replaceOnce(
  src,
  L(
    "                            className={`w-1.5 h-1.5 rounded-full ${",
    "                                lockedShift === 'akmal'",
    "                                    ? 'bg-[#1f4fd8]'",
    "                                    : lockedShift === 'rian'",
    "                                    ? 'bg-[#0f766e]'",
    "                                    : lockedShift === 'all'",
    "                                    ? 'bg-[#4338ca]'",
    "                                    : 'bg-[#d97706]'",
    "                            }`}"
  ),
  L(
    "                            className=\"w-1.5 h-1.5 rounded-full\"",
    "                            style={{ backgroundColor: shiftDotColor }}"
  ),
  'badgeDot'
);

// 5) Toast: avoid empty label for shiftless branch
src = replaceOnce(
  src,
  "            showToast(`\ud83d\udd12 Kunci PC ini diset ke: ${getShiftLabel(nextShift)}`);",
  L(
    "            const lockedLabel = getShiftLabel(nextShift) || getPickerBranchLabel();",
    "            showToast(`\ud83d\udd12 Kunci PC ini diset ke: ${lockedLabel}`);"
  ),
  'toastLockedShift'
);

// 6) Caption under input: avoid dangling "dari " when shiftless
src = replaceOnce(
  src,
  L(
    "                    {lockedShift",
    "                        ? `Otomatis merata dari ${getShiftLabel(lockedShift)}`",
    "                        : 'Klik Pilih Picker untuk kunci shift atau tambah picker baru'}"
  ),
  L(
    "                    {lockedShift",
    "                        ? (isShiftlessBranch()",
    "                            ? 'Otomatis merata ke semua picker hari ini'",
    "                            : `Otomatis merata dari ${getShiftLabel(lockedShift)}`)",
    "                        : 'Klik Pilih Picker untuk kunci shift atau tambah picker baru'}"
  ),
  'captionText'
);

if (src === original) {
  console.log('NOTHING CHANGED');
  process.exit(1);
}

// Restore CRLF and write as UTF-8 without BOM
const out = src.replace(/\n/g, '\r\n');
fs.writeFileSync(path, out, 'utf8');
console.log('WRITE: done');
