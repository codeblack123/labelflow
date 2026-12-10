const fs = require('fs');
const p = 'src/components/PickerSelectorModal.tsx';
let s = fs.readFileSync(p, 'utf8');
const before = s;
const report = [];

// 1. Kembalikan dependency array: `shiftless` dideklarasikan setelah callback ini (TDZ).
const depOld = '  }, [isOpen, showTutorial, shiftless]);\n\n  useLayoutEffect(() => {';
const depNew = '  }, [isOpen, showTutorial]);\n\n  useLayoutEffect(() => {';
if (s.includes(depOld)) { s = s.replace(depOld, () => depNew); report.push('dep reverted'); }
else report.push('dep MISS');

// 2. Pakai nilai lokal di dalam callback, bukan variabel render-scope.
const headOld = '    const lines: CalloutGeometry[\'lines\'] = [];\n    const modalLeft = mRect.left - oRect.left;';
const headNew = '    const shiftlessNow = isShiftlessBranch();\n    const lines: CalloutGeometry[\'lines\'] = [];\n    const modalLeft = mRect.left - oRect.left;';
if (s.includes(headOld)) { s = s.replace(headOld, () => headNew); report.push('local ok'); }
else report.push('local MISS');

// 3. Ganti pemakaian di nomor callout.
const numPairs = [
  ["num: shiftless ? '01' : '02',", "num: shiftlessNow ? '01' : '02',"],
  ["num: shiftless ? '02' : '03',", "num: shiftlessNow ? '02' : '03',"],
  ["num: shiftless ? '03' : '04',", "num: shiftlessNow ? '03' : '04',"],
  ["num: shiftless ? '04' : '05',", "num: shiftlessNow ? '04' : '05',"],
];
for (const [o, n] of numPairs) {
  if (s.includes(o)) { s = s.replace(o, () => n); report.push('num ok'); }
  else report.push('num MISS');
}

if (s !== before) { fs.writeFileSync(p, s, 'utf8'); report.push('WRITTEN'); }
else report.push('NO CHANGE');
console.log(report.join(' | '));
