"""
Terapkan perbaikan pesan error qty mismatch ke src/App.tsx.

apply_diff pada App.tsx gagal menulis ke disk (laporan "modified" tapi
git diff kosong), jadi patch dilakukan langsung di level byte dengan
verifikasi jumlah kemunculan setiap pola sebelum menulis.
"""
import sys
from pathlib import Path

PATH = Path("src/App.tsx")

IMPORT_OLD = """import GlobalNotificationModal from './components/GlobalNotificationModal';
"""

IMPORT_NEW = """import GlobalNotificationModal from './components/GlobalNotificationModal';
import QtyMismatchModal from './components/QtyMismatchModal';
import { describeProcessFailure, QtyMismatchPayload } from './utils/errorMessages';
"""

STATE_UPLOAD_OLD = """    const [duplicateData, setDuplicateData] = useState<{ count: number; items: any[]; onForceReProcess?: () => Promise<void>; } | null>(null);
"""

STATE_UPLOAD_NEW = """    const [duplicateData, setDuplicateData] = useState<{ count: number; items: any[]; onForceReProcess?: () => Promise<void>; } | null>(null);
    const [qtyMismatchData, setQtyMismatchData] = useState<QtyMismatchPayload | null>(null);
"""

STATE_TEST_OLD = """    const [testError, setTestError] = useState<string | undefined>();
"""

STATE_TEST_NEW = """    const [testError, setTestError] = useState<string | undefined>();
    const [testQtyMismatchData, setTestQtyMismatchData] = useState<QtyMismatchPayload | null>(null);
"""

CATCH_UPLOAD_OLD = """            if (err.response) {
                const msg = typeof detail === 'string' ? detail : (detail?.message || err.response.statusText);
                setError(`Backend error: ${msg}`);
            } else {
                setError("Gagal terhubung ke backend. Pastikan backend sudah menyala.");
            }
"""

CATCH_UPLOAD_NEW = """            // Qty tidak cocok bukan kerusakan server, jadi tidak dibungkus
            // "Backend error". Modal menjelaskan item mana yang perlu diperbaiki.
            const failure = describeProcessFailure(err);
            setError(failure.message);
            if (failure.qtyMismatch) setQtyMismatchData(failure.qtyMismatch);
"""

CATCH_TEST_OLD = """            if (err.response) {
                const msg = typeof detail === 'string' ? detail : (detail?.message || err.response.statusText);
                setTestError(`Backend error: ${msg}`);
            } else {
                setTestError("Gagal terhubung ke backend. Pastikan backend sudah menyala.");
            }
"""

CATCH_TEST_NEW = """            const failure = describeProcessFailure(err);
            setTestError(failure.message);
            if (failure.qtyMismatch) setTestQtyMismatchData(failure.qtyMismatch);
"""

CATCH_UPLOAD2_OLD = """            const detail = err.response?.data?.detail;
            setError2(typeof detail === 'string' ? detail : "Gagal terhubung ke backend.");
"""

CATCH_UPLOAD2_NEW = """            const failure = describeProcessFailure(err);
            setError2(failure.message);
            if (failure.qtyMismatch) setQtyMismatchData(failure.qtyMismatch);
"""

TOAST_PRO_OLD = """            const errorMessage = typeof detail === 'string' ? detail : (detail?.message || '\u274c Error saat memproses batch');
            showToast(errorMessage);
"""

TOAST_PRO_NEW = """            showToast(`\u274c ${describeProcessFailure(err).message}`);
"""

TOAST_BATCH_OLD = """            const errorMessage = typeof detail === 'string' ? detail : (detail?.message || '\u274c Error saat memproses batch');
            showToast(errorMessage.startsWith('DATA MISMATCH') ? `\u26a0\ufe0f ${errorMessage}` : errorMessage);
"""

TOAST_BATCH_NEW = """            showToast(`\u274c ${describeProcessFailure(err).message}`);
"""

MODAL_ANCHOR_OLD = """            <header className="sticky top-0 z-30"""

MODAL_ANCHOR_NEW = """            <QtyMismatchModal
                isOpen={!!qtyMismatchData}
                onClose={() => setQtyMismatchData(null)}
                mismatches={qtyMismatchData?.items || []}
                total={qtyMismatchData?.total || 0}
            />
            <QtyMismatchModal
                isOpen={!!testQtyMismatchData}
                onClose={() => setTestQtyMismatchData(null)}
                mismatches={testQtyMismatchData?.items || []}
                total={testQtyMismatchData?.total || 0}
            />
            <header className="sticky top-0 z-30"""

# (pola lama, pola baru, jumlah kemunculan yang diharapkan)
REPLACEMENTS = [
    (IMPORT_OLD, IMPORT_NEW, 1),
    (STATE_UPLOAD_OLD, STATE_UPLOAD_NEW, 1),
    (STATE_TEST_OLD, STATE_TEST_NEW, 1),
    (CATCH_UPLOAD_OLD, CATCH_UPLOAD_NEW, 1),
    (CATCH_TEST_OLD, CATCH_TEST_NEW, 1),
    (CATCH_UPLOAD2_OLD, CATCH_UPLOAD2_NEW, 1),
    (TOAST_PRO_OLD, TOAST_PRO_NEW, 1),
    (TOAST_BATCH_OLD, TOAST_BATCH_NEW, 3),
    (MODAL_ANCHOR_OLD, MODAL_ANCHOR_NEW, 1),
]


def main() -> int:
    raw = PATH.read_bytes()
    # Jangan sentuh file apa pun kalau line ending tidak konsisten.
    if raw.count(b"\r\n") != raw.count(b"\n"):
        print("BATAL: file memakai campuran CRLF dan LF")
        return 1

    text = raw.decode("utf-8").replace("\r\n", "\n")

    for old, new, expected in REPLACEMENTS:
        found = text.count(old)
        if found != expected:
            print(f"BATAL: pola ditemukan {found}x, diharapkan {expected}x")
            print("---")
            print(old[:160])
            return 1
        text = text.replace(old, new)

    PATH.write_bytes(text.replace("\n", "\r\n").encode("utf-8"))
    print("OK: 11 penggantian diterapkan (9 pola)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
