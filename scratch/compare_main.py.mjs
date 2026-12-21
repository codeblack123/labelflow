// Bandingkan main.py di workspace dengan yang dipakai server lokal.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const A = 'main.py';
const B = 'C:/Users/jgilb/OneDrive/Dokumen/script/shipping-label-customizer/main.py';

const info = (p) => {
    const buf = readFileSync(p);
    return {
        path: p,
        bytes: statSync(p).size,
        lines: buf.toString('utf8').split('\n').length,
        sha: createHash('sha256').update(buf).digest('hex').slice(0, 16),
    };
};

const a = info(A);
const b = info(B);
console.log('WORKSPACE', JSON.stringify(a));
console.log('SERVER   ', JSON.stringify(b));
console.log('IDENTICAL', a.sha === b.sha);
