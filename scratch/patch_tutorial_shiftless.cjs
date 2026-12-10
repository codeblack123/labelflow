const fs = require('fs');
const p = 'src/components/PickerSelectorModal.tsx';
let s = fs.readFileSync(p, 'utf8');
const before = s;
const report = [];

// A. Grid columns: 4 kartu saat shiftless
const gridOld = '              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">';
const gridNew = '              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${shiftless ? \'lg:grid-cols-4\' : \'lg:grid-cols-5\'}`}>';
if (s.includes(gridOld)) { s = s.replace(gridOld, () => gridNew); report.push('A ok'); }
else report.push('A MISS');

// B. Kartu 01 (Kunci shift) hanya untuk cabang bershift
const card1Start = '                <div\n                  ref={card1Ref}';
const iStart = s.indexOf(card1Start);
if (iStart === -1) {
  report.push('B MISS start');
} else {
  const iEnd = s.indexOf('\n                </div>\n', iStart);
  if (iEnd === -1) {
    report.push('B MISS end');
  } else {
    const block = s.slice(iStart, iEnd + '\n                </div>\n'.length);
    const indented = block.split('\n').map((l) => (l ? '  ' + l : l)).join('\n');
    const wrapped = '                {!shiftless && (\n' + indented + '                )}\n';
    s = s.slice(0, iStart) + wrapped + s.slice(iStart + block.length);
    report.push('B ok');
  }
}

// C. Nomor kartu menyesuaikan jumlah kartu
const numMap = [
  ['02', 'Search'],
  ['03', 'UserPlus'],
  ['04', 'UserX'],
  ['05', 'UserCheck'],
];
for (const [num, icon] of numMap) {
  const oldNum = '                      ' + num + '\n                    </span>\n                    <' + icon;
  const newNum = '                      {shiftless ? \'' + String(Number(num) - 1).padStart(2, '0') + '\' : \'' + num + '\'}\n                    </span>\n                    <' + icon;
  if (s.includes(oldNum)) { s = s.replace(oldNum, () => newNum); report.push('C' + num + ' ok'); }
  else report.push('C' + num + ' MISS');
}

// D. Teks panduan pencarian: jangan sebut "kedua shift" di cabang shiftless
const copyOld = '                    Ketik nama picker untuk menyaring kedua shift, lalu klik ikon silang untuk menghapus pencarian. Kolom cari selalu kembali kosong saat modal ditutup';
const copyNew = '                    {shiftless\n                      ? \'Ketik nama picker untuk menyaring daftar, lalu klik ikon silang untuk menghapus pencarian. Kolom cari selalu kembali kosong saat modal ditutup\'\n                      : \'Ketik nama picker untuk menyaring kedua shift, lalu klik ikon silang untuk menghapus pencarian. Kolom cari selalu kembali kosong saat modal ditutup\'}';
if (s.includes(copyOld)) { s = s.replace(copyOld, () => copyNew); report.push('D ok'); }
else report.push('D MISS');

if (s !== before) {
  fs.writeFileSync(p, s, 'utf8');
  report.push('WRITTEN');
} else {
  report.push('NO CHANGE');
}
console.log(report.join(' | '));
