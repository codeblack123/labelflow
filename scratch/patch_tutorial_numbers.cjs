const fs = require('fs');
const p = 'src/components/PickerSelectorModal.tsx';
let s = fs.readFileSync(p, 'utf8');
const before = s;
const report = [];

// Nomor callout mengikuti jumlah kartu: shiftless tidak punya kartu "Kunci shift".
const pairs = [
  ["        id: 'search',\n        num: '02',", "        id: 'search',\n        num: shiftless ? '01' : '02',"],
  ["        id: 'addpicker',\n        num: '03',", "        id: 'addpicker',\n        num: shiftless ? '02' : '03',"],
  ["        id: 'exclude',\n        num: '04',", "        id: 'exclude',\n        num: shiftless ? '03' : '04',"],
  ["        id: 'autopick',\n        num: '05',", "        id: 'autopick',\n        num: shiftless ? '04' : '05',"],
];
for (const [oldTxt, newTxt] of pairs) {
  if (s.includes(oldTxt)) { s = s.replace(oldTxt, () => newTxt); report.push('num ok'); }
  else report.push('num MISS');
}

// shiftless dipakai di dalam callback, jadi harus masuk dependency
const depOld = '  }, [isOpen, showTutorial]);\n\n  useLayoutEffect(() => {';
const depNew = '  }, [isOpen, showTutorial, shiftless]);\n\n  useLayoutEffect(() => {';
if (s.includes(depOld)) { s = s.replace(depOld, () => depNew); report.push('dep ok'); }
else report.push('dep MISS');

if (s !== before) { fs.writeFileSync(p, s, 'utf8'); report.push('WRITTEN'); }
else report.push('NO CHANGE');
console.log(report.join(' | '));
