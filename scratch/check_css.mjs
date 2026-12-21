// Verify the emitted CSS bundle actually contains the Tailwind utilities the
// app uses, and that no CDN reference survives into the build.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'dist/assets';
const cssFiles = readdirSync(dir).filter((f) => f.endsWith('.css'));
const checks = [
    ['.lg\\:flex', 'responsive lg:flex utility'],
    ['--theme-50', 'theme CSS variables'],
    ['backdrop-blur', 'backdrop-blur utility'],
    ['grid-cols-1', 'responsive grid utility'],
    ['dark\\:', 'dark mode variant'],
    ['cdn.tailwindcss', 'CDN reference (must be absent)'],
    ['@tailwind', 'unprocessed directive (must be absent)'],
];

for (const f of cssFiles) {
    const css = readFileSync(join(dir, f), 'utf8');
    console.log(`FILE ${f} bytes=${Buffer.byteLength(css)}`);
    for (const [needle, label] of checks) {
        const present = css.includes(needle);
        const shouldExist = !label.includes('must be absent');
        const ok = present === shouldExist;
        console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label} = ${present}`);
    }
}

const html = readFileSync('dist/index.html', 'utf8');
console.log(`\nINDEX bytes=${Buffer.byteLength(html)}`);
for (const [needle, label] of [
    ['cdn.tailwindcss', 'CDN script (must be absent)'],
    ['__LABELFLOW_BOOTED__', 'boot signal'],
    ['boot-fallback', 'boot fallback markup'],
    ['labelflow_boot_retry_at', 'retry guard key'],
    ['_boot', 'cache-bust param'],
    ['/assets/', 'hashed assets'],
]) {
    const present = html.includes(needle);
    const shouldExist = !label.includes('must be absent');
    console.log(`  ${present === shouldExist ? 'OK  ' : 'FAIL'} ${label} = ${present}`);
}
