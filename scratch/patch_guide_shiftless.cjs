const fs = require('fs');
const p = 'docs/setup_kalindosby_picker_schedule_guide.md';
const raw = fs.readFileSync(p, 'utf8');
const hadCRLF = raw.includes('\r\n');
let s = raw.replace(/\r\n/g, '\n');
const before = s;
const report = [];

// 1. Uji RPC: Surabaya tidak memakai shift, jadi shift_key = 'surabaya'
const rpcOld = "### 3g. Uji cepat RPC (opsional, aman)\n\n```sql\nSELECT public.kalindosby_claim_picker_slot(\n  to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD'),\n  'akmal',";
const rpcNew = "### 3g. Uji cepat RPC (opsional, aman)\n\nSurabaya tidak memakai pembagian shift, jadi `shift_key` selalu `'surabaya'`.\n\n```sql\nSELECT public.kalindosby_claim_picker_slot(\n  to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD'),\n  'surabaya',";
if (s.includes(rpcOld)) { s = s.replace(rpcOld, () => rpcNew); report.push('rpc ok'); }
else report.push('rpc MISS');

// 2. Langkah 5: sesuaikan harapan verifikasi UI
const uiOld = "4. Pastikan:\n   - Tidak ada lagi pesan error \"tabel ... tidak ditemukan\".\n   - Daftar picker hari ini tampil.\n   - Tombol klaim picker berfungsi (skor bertambah).\n   - Pengecualian picker tersinkron antar PC (buka di 2 PC, cek perubahan muncul di keduanya).";
const uiNew = "4. Pastikan:\n   - Tidak ada lagi pesan error \"tabel ... tidak ditemukan\".\n   - Daftar picker hari ini tampil sebagai **satu daftar datar** tanpa label shift.\n   - Toolbar \"Shift PC ini\" dan tombol kunci shift **tidak muncul**.\n   - Tombol klaim picker berfungsi (skor bertambah).\n   - Tambah picker harian dan kecualikan picker berfungsi.\n   - Pengecualian picker tersinkron antar PC (buka di 2 PC, cek perubahan muncul di keduanya).";
if (s.includes(uiOld)) { s = s.replace(uiOld, () => uiNew); report.push('ui ok'); }
else report.push('ui MISS');

if (s !== before) {
  const out = hadCRLF ? s.replace(/\n/g, '\r\n') : s;
  fs.writeFileSync(p, out, 'utf8');
  report.push('WRITTEN');
} else report.push('NO CHANGE');
console.log(report.join(' | '));
