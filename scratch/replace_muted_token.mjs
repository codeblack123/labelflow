// Ganti token teks redup #6C7383 -> #5F6675 pada komponen yang dipakai di layar awal.
// #6C7383 hanya mencapai 4.36 pada #F7F5F0 dan 4.03 pada #EFECE6, di bawah ambang AA 4.5.
// #5F6675 mencapai 5.29 / 4.89 / 5.76 sehingga lolos di semua latar terang.
import { readFileSync, writeFileSync } from 'node:fs';

const FILES = ['src/components/LandingPage.tsx', 'src/components/LoginPage.tsx'];
const FROM = '#6C7383';
const TO = '#5F6675';

let total = 0;
for (const path of FILES) {
    const before = readFileSync(path, 'utf8');
    const count = before.split(FROM).length - 1;
    const after = before.split(FROM).join(TO);
    writeFileSync(path, after, 'utf8');
    total += count;
    console.log(`${path} replaced=${count} remaining=${after.split(FROM).length - 1}`);
}
console.log(`TOTAL replaced=${total}`);
