import { describeProcessFailure } from './_errorMessages.mjs';

let failures = 0;

function check(label, actual, expected) {
    if (actual !== expected) {
        console.error(`GAGAL ${label}\n  dapat : ${actual}\n  harap : ${expected}`);
        failures++;
    } else {
        console.log(`OK    ${label}`);
    }
}

// 1. QTY_MISMATCH: 409 dengan detail objek. Ini kasus di screenshot.
const mismatch = describeProcessFailure({
    response: {
        status: 409,
        statusText: 'Conflict',
        data: {
            detail: {
                code: 'QTY_MISMATCH',
                message: 'Qty di Excel lebih besar dari qty di label PDF asli untuk 1 item. Proses dihentikan untuk mencegah selisih barang.',
                total: 1,
                mismatches: [{ order_id: 'AWB1', sku: 'SKU-A', excel_qty: 5, pdf_qty: 2, status: 'excel_gt_pdf', reason: 'x', page_index: 0 }],
            },
        },
    },
});
check('pesan QTY_MISMATCH tidak memakai prefix Backend error', /Backend error/.test(mismatch.message), false);
check('pesan QTY_MISMATCH menyebut jumlah item', mismatch.message.includes('1 item'), true);
check('modal menerima total', mismatch.qtyMismatch.total, 1);
check('modal menerima baris mismatch', mismatch.qtyMismatch.items.length, 1);
check('excel_qty terpetakan', mismatch.qtyMismatch.items[0].excel_qty, 5);
check('pdf_qty terpetakan', mismatch.qtyMismatch.items[0].pdf_qty, 2);
check('order_id terpetakan', mismatch.qtyMismatch.items[0].order_id, 'AWB1');

// 2. Message panjang dari backend tidak boleh merembes apa adanya untuk QTY_MISMATCH.
const rawBackend = 'Qty di Excel lebih besar dari qty di label PDF asli untuk 1 item. Proses dihentikan untuk mencegah selisih barang.';
check('kalimat backend mentah tidak dipakai ulang', mismatch.message.includes(rawBackend), false);

// 3. Error string biasa tetap diteruskan.
const plain = describeProcessFailure({ response: { status: 400, statusText: 'Bad Request', data: { detail: 'File Excel kosong.' } } });
check('detail string diteruskan', plain.message, 'File Excel kosong.');
check('detail string tanpa modal qty', plain.qtyMismatch, undefined);

// 4. PL_DETECTED (objek tanpa total) jatuh ke message-nya, bukan undefined.
const pl = describeProcessFailure({
    response: { status: 400, statusText: 'Bad Request', data: { detail: { code: 'PL_DETECTED', message: "File 'a.pdf' terdeteksi sebagai Picking List (PL)." } } },
});
check('objek non-qty memakai message', pl.message, "File 'a.pdf' terdeteksi sebagai Picking List (PL).");
check('objek non-qty tanpa modal', pl.qtyMismatch, undefined);

// 5. Tidak ada respons sama sekali: pesan koneksi yang selama ini dikenal staf.
const offline = describeProcessFailure(new Error('Network Error'));
check('tanpa respons memakai pesan koneksi', offline.message, 'Gagal terhubung ke backend. Pastikan backend sudah menyala.');

// 6. Respons tanpa detail dan tanpa statusText tidak menghasilkan "Backend error: undefined".
const empty = describeProcessFailure({ response: { status: 500, statusText: '', data: {} } });
check('tidak pernah menghasilkan "undefined"', /undefined/.test(empty.message), false);
check('ada pesan cadangan', empty.message.length > 10, true);

// 7. total 0 tapi ada baris: pakai jumlah baris, jangan tampilkan "0 item".
const zeroTotal = describeProcessFailure({
    response: { status: 409, statusText: 'Conflict', data: { detail: { code: 'QTY_MISMATCH', total: 0, mismatches: [{ order_id: 'A', sku: 'B', excel_qty: 3, pdf_qty: 1 }] } } },
});
check('total 0 jatuh ke jumlah baris', zeroTotal.qtyMismatch.total, 1);

// 8. null pdf_qty dipertahankan sebagai null agar modal menampilkan "-".
const nullPdf = describeProcessFailure({
    response: { status: 409, statusText: 'Conflict', data: { detail: { code: 'QTY_MISMATCH', total: 1, mismatches: [{ order_id: 'A', sku: 'B', excel_qty: 3, pdf_qty: null }] } } },
});
check('pdf_qty null dipertahankan', nullPdf.qtyMismatch.items[0].pdf_qty, null);

console.log('');
if (failures > 0) {
    console.error(`${failures} pemeriksaan gagal`);
    process.exit(1);
}
console.log('Semua pemeriksaan lulus');
