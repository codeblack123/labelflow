"""Patch App.tsx: longgarkan timeout cek /backend-version dan beri timeout pada fallback root.

Dijalankan sekali; gagal keras bila pola tidak ditemukan tepat satu kali.
"""
import sys
from pathlib import Path

TARGET = Path("src/App.tsx")

text = TARGET.read_text(encoding="utf-8", newline="")
nl = "\r\n" if "\r\n" in text else "\n"


def block(*lines):
    return nl.join(lines)


old_fetch = block(
    "                    try {",
    "                        const controller = new AbortController();",
    "                        const timeoutId = setTimeout(() => controller.abort(), 2000);",
    "                        const res = await fetch(`${API_CONFIG.BASE_URL}/backend-version`, { signal: controller.signal });",
    "                        clearTimeout(timeoutId);",
)

new_fetch = block(
    "                    try {",
    "                        // Backend lokal bisa lambat saat sedang merender PDF, jadi beri",
    "                        // waktu lebih longgar daripada 2 detik agar tidak salah dianggap mati.",
    "                        const controller = new AbortController();",
    "                        const timeoutId = setTimeout(() => controller.abort(), 5000);",
    "                        const res = await fetch(`${API_CONFIG.BASE_URL}/backend-version`, { signal: controller.signal });",
    "                        clearTimeout(timeoutId);",
)

old_root = block(
    "                        } else {",
    "                            // Endpoint /backend-version does not exist yet -> Running old main.py!",
    "                            const rootRes = await fetch(`${API_CONFIG.BASE_URL}/`, { signal: controller.signal });",
    "                            if (rootRes.ok) {",
)

new_root = block(
    "                        } else {",
    "                            // Endpoint /backend-version does not exist yet -> Running old main.py!",
    "                            // Pakai controller baru: controller sebelumnya sudah di-clearTimeout",
    "                            // sehingga tidak punya batas waktu dan bisa menggantung.",
    "                            const rootCtrl = new AbortController();",
    "                            const rootTimeoutId = setTimeout(() => rootCtrl.abort(), 5000);",
    "                            const rootRes = await fetch(`${API_CONFIG.BASE_URL}/`, { signal: rootCtrl.signal });",
    "                            clearTimeout(rootTimeoutId);",
    "                            if (rootRes.ok) {",
)

for name, old, new in (("fetch", old_fetch, new_fetch), ("root", old_root, new_root)):
    count = text.count(old)
    if count != 1:
        print(f"FAIL {name}: ditemukan {count} kemunculan, harus 1")
        sys.exit(1)
    text = text.replace(old, new, 1)

TARGET.write_text(text, encoding="utf-8", newline="")
print("OK: App.tsx dipatch (timeout 5000, fallback root punya controller sendiri)")
