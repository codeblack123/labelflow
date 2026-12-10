const fs = require('fs');
const path = 'src/App.tsx';
let src = fs.readFileSync(path, 'utf8');
const original = src;

function replaceOnce(haystack, needle, replacement, label) {
  const idx = haystack.indexOf(needle);
  if (idx === -1) {
    console.log(`MISS: ${label}`);
    return haystack;
  }
  const count = haystack.split(needle).length - 1;
  if (count !== 1) {
    console.log(`AMBIGUOUS (${count}): ${label}`);
    return haystack;
  }
  console.log(`OK: ${label}`);
  return haystack.slice(0, idx) + replacement + haystack.slice(idx + needle.length);
}

// 1) Import additions
const importNeedle = `    getShiftLabel,\n    getTodayJakartaInfo,`;
const importRepl = `    getShiftLabel,\n    getBranchShifts,\n    isShiftlessBranch,\n    getTodayJakartaInfo,`;
src = replaceOnce(src, importNeedle, importRepl, 'import');

// 2) shiftSummaryLabel -> shiftless-aware, with dynamic color vars
const labelNeedle = [
"        const shiftSummaryLabel = lockedShift",
"            ? `${getShiftLabel(lockedShift)}${isMatchedMeta ? ` \u00b7 ${selectedPickerMeta.assignCount}x` : ''}`",
"            : isMatchedMeta",
"                ? `${selectedPickerMeta.shiftLabel} \u00b7 ${selectedPickerMeta.assignCount}x`",
"                : 'Belum kunci shift';",
].join('\n');

const labelRepl = [
"        const shiftless = isShiftlessBranch();",
"        const activeShiftDef = lockedShift && lockedShift !== 'all'",
"            ? getBranchShifts().find((s) => s.key === lockedShift)",
"            : undefined;",
"        const shiftDotColor = activeShiftDef?.color ?? (lockedShift === 'all' ? '#4338ca' : '#d97706');",
"",
"        const shiftSummaryLabel = shiftless",
"            ? (isMatchedMeta",
"                ? `${selectedPickerMeta.staffName} \u00b7 ${selectedPickerMeta.assignCount}x`",
"                : pickerName.trim() || 'Pilih picker')",
"            : lockedShift",
"                ? `${getShiftLabel(lockedShift)}${isMatchedMeta ? ` \u00b7 ${selectedPickerMeta.assignCount}x` : ''}`",
"                : isMatchedMeta",
"                    ? `${selectedPickerMeta.shiftLabel} \u00b7 ${selectedPickerMeta.assignCount}x`",
"                    : 'Belum kunci shift';",
].join('\n');
src = replaceOnce(src, labelNeedle, labelRepl, 'shiftSummaryLabel');

// 3) Badge className -> dynamic
const clsNeedle = [
"                        className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${",
"                            lockedShift === 'akmal'",
"                                ? 'bg-[#f3f6ff] text-[#1f4fd8] border-[#1f4fd8]/25 hover:bg-[#eaf0ff]'",
"                                : lockedShift === 'rian'",
"                                ? 'bg-[#f0fdfa] text-[#0f766e] border-[#0f766e]/25 hover:bg-[#ccfbf1]/60'",
"                                : lockedShift === 'all'",
"                                ? 'bg-[#eef2ff] text-[#4338ca] border-[#4338ca]/25 hover:bg-[#e0e7ff]'",
"                                : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:bg-[#FEF3C7]'",
"                        }`}",
].join('\n');

const clsRepl = [
"                        className={`font-['IBM_Plex_Mono',monospace] text-[11px] font-medium px-2.5 py-1 rounded-md border inline-flex items-center gap-1.5 transition-colors duration-150 cursor-pointer tabular-nums ${",
"                            lockedShift === 'all'",
"                                ? 'bg-[#eef2ff] text-[#4338ca] border-[#4338ca]/25 hover:bg-[#e0e7ff]'",
"                                : activeShiftDef",
"                                ? 'bg-[#f3f6ff] text-[#1f4fd8] border-[#1f4fd8]/25 hover:bg-[#eaf0ff]'",
"                                : 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A] hover:bg-[#FEF3C7]'",
"                        }`}",
].join('\n');
src = replaceOnce(src, clsNeedle, clsRepl, 'badgeClassName');

// 4) Badge dot -> dynamic color
const dotNeedle = [
"                            className={`w-1.5 h-1.5 rounded-full ${",
"                                lockedShift === 'akmal'",
"                                    ? 'bg-[#1f4fd8]'",
"                                    : lockedShift === 'rian'",
"                                    ? 'bg-[#0f766e]'",
"                                    : lockedShift === 'all'",
"                                    ? 'bg-[#4338ca]'",
"                                    : 'bg-[#d97706]'",
"                            }`}",
].join('\n');

const dotRepl = [
"                            className=\"w-1.5 h-1.5 rounded-full\"",
"                            style={{ backgroundColor: shiftDotColor }}",
].join('\n');
src = replaceOnce(src, dotNeedle, dotRepl, 'badgeDot');

// 5) Toast in handleLockedShiftChange: avoid empty label for shiftless
const toastNeedle = "            showToast(`\ud83d\udd12 Kunci PC ini diset ke: ${getShiftLabel(nextShift)}`);";
const toastRepl = [
"            const lockedLabel = getShiftLabel(nextShift) || getPickerBranchLabel();",
"            showToast(`\ud83d\udd12 Kunci PC ini diset ke: ${lockedLabel}`);",
].join('\n');
src = replaceOnce(src, toastNeedle, toastRepl, 'toastLockedShift');

// 6) Helper caption: avoid dangling 'dari ' for shiftless
const captionNeedle = [
"                    {lockedShift",
"                        ? `Otomatis merata dari ${getShiftLabel(lockedShift)}`",
"                        : 'Klik Pilih Picker untuk kunci shift atau tambah picker baru'}",
].join('\n');
const captionRepl = [
"                    {lockedShift",
"                        ? (isShiftlessBranch()",
"                            ? 'Otomatis merata ke semua picker hari ini'",
"                            : `Otomatis merata dari ${getShiftLabel(lockedShift)}`)",
"                        : 'Klik Pilih Picker untuk kunci shift atau tambah picker baru'}",
].join('\n');
src = replaceOnce(src, captionNeedle, captionRepl, 'captionText');

if (src === original) {
  console.log('NOTHING CHANGED');
  process.exit(1);
}

fs.writeFileSync(path, src, 'utf8');
console.log('WRITE: done');
