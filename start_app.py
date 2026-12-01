import os
import re
import shutil
import subprocess
import sys
import time

# =============================================================
# KONFIGURASI PATH DINAMIS (Mendukung OneDrive & Non-OneDrive)
# =============================================================
USER_PROFILE = os.path.expanduser("~")
BACKEND_PORT = 8001


def find_dir_ci(parent: str, target_name: str):
    """Mencari subfolder secara case-insensitive tanpa langsung membuat folder baru."""
    if parent and os.path.isdir(parent):
        try:
            for item in os.listdir(parent):
                if item.lower() == target_name.lower():
                    full_path = os.path.join(parent, item)
                    if os.path.isdir(full_path):
                        return full_path
        except OSError:
            pass
    return None


def find_or_create_dir(parent: str, target_name: str) -> str:
    """Mencari subfolder (case-insensitive) atau membuatnya jika belum ada."""
    existing = find_dir_ci(parent, target_name)
    if existing:
        return existing
    new_path = os.path.join(parent, target_name)
    os.makedirs(new_path, exist_ok=True)
    return new_path


def get_base_directory() -> str:
    r"""
    Menentukan direktori backend aktif secara otomatis:
    1. Folder tempat start_app.py dijalankan jika sudah berisi main.py.
    2. Lokasi standar di Documents / OneDrive\Documents / OneDrive\Dokumen / C:\labelflow yang sudah berisi main.py.
    3. Fallback membuat Documents\SCRIPT\shipping-label-customizer.
    """
    self_dir = os.path.dirname(os.path.abspath(__file__))
    if os.path.isfile(os.path.join(self_dir, "main.py")):
        return self_dir

    candidate_paths = []
    for doc_root in (
        find_dir_ci(USER_PROFILE, "Documents"),
        os.path.join(USER_PROFILE, "OneDrive", "Documents"),
        os.path.join(USER_PROFILE, "OneDrive", "Dokumen"),
    ):
        if doc_root and os.path.isdir(doc_root):
            script_dir = find_dir_ci(doc_root, "SCRIPT")
            if script_dir:
                app_dir = find_dir_ci(script_dir, "shipping-label-customizer")
                if app_dir:
                    candidate_paths.append(app_dir)
                candidate_paths.append(script_dir)

    candidate_paths.append(r"C:\labelflow")

    for path in candidate_paths:
        if os.path.isfile(os.path.join(path, "main.py")):
            return path

    docs_dir = find_or_create_dir(USER_PROFILE, "Documents")
    script_dir = find_or_create_dir(docs_dir, "SCRIPT")
    return find_or_create_dir(script_dir, "shipping-label-customizer")


BASE_DIR = get_base_directory()


def kill_old_backend_port(port: int = BACKEND_PORT):
    """Mematikan proses backend lama yang masih menahan port 8001 agar tidak bentrok."""
    print(f"➤ Mengecek dan membersihkan proses lama di port {port}...")
    ps_cmd = (
        f"Get-NetTCPConnection -LocalPort {port} -ErrorAction SilentlyContinue | "
        "Select-Object -ExpandProperty OwningProcess -Unique | "
        "ForEach-Object { if ($_ -gt 0) { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue; "
        "Write-Output \"Stopped PID $_\" } }"
    )
    try:
        res = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            timeout=10,
        )
        output = (res.stdout or "").strip()
        if output:
            print(f"✔ {output}")
            time.sleep(0.8)
        else:
            print(f"✔ Port {port} bersih.")
    except Exception as e:
        print(f"⚠️ Peringatan saat membersihkan port {port}: {e}")


def check_requirements():
    """Mengecek Python aktif (npm tidak lagi wajib untuk PC operator gudang)."""
    print(f"✔ Menggunakan Python: {sys.executable}")
    if not shutil.which("npm"):
        print("ℹ️ Info: 'npm' tidak terpasang (aman, hanya dibutuhkan jika build frontend).")


def install_python_dependencies():
    """Memastikan seluruh library backend terpasang pada interpreter Python yang aktif."""
    required_modules = ("uvicorn", "fastapi", "fitz", "reportlab", "pandas", "openpyxl", "httpx")
    check_code = f"import {', '.join(required_modules)}"
    check = subprocess.run([sys.executable, "-c", check_code], capture_output=True, text=True)
    if check.returncode == 0:
        print("✔ Semua dependensi Python backend sudah siap.")
        return

    print("➤ Menginstall dependensi Python yang kurang...")
    req_file = os.path.join(BASE_DIR, "requirements.txt")
    try:
        if os.path.isfile(req_file):
            subprocess.run([sys.executable, "-m", "pip", "install", "-r", req_file], check=True)
        else:
            subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "pip",
                    "install",
                    "fastapi",
                    "uvicorn",
                    "python-multipart",
                    "pandas",
                    "openpyxl",
                    "pymupdf",
                    "reportlab",
                    "httpx",
                    "pydantic",
                    "xlsxwriter",
                    "qrcode",
                    "pillow",
                ],
                check=True,
            )
        print("✔ Dependensi Python berhasil disiapkan.")
    except Exception as e:
        print(f"⚠️ Peringatan: Gagal menginstall dependensi otomatis. Error: {e}")


def fix_start_bat():
    """
    Memperbaiki start.bat secara aman:
    - Membersihkan pola rusak '-m python -m uvicorn' jika sempat terjadi sebelumnya.
    - Mengubah pemanggilan 'uvicorn ' polos menjadi 'python -m uvicorn ' hanya jika '-m uvicorn' belum ada.
    """
    start_bat = os.path.join(BASE_DIR, "start.bat")
    if not os.path.isfile(start_bat):
        return

    try:
        with open(start_bat, "r", encoding="utf-8", errors="ignore") as f:
            content = f.read()

        updated = content
        # Pulihkan jika pernah terduplikasi menjadi '... -m python -m uvicorn'
        updated = re.sub(r"-m\s+python\s+-m\s+uvicorn\b", "-m uvicorn", updated, flags=re.IGNORECASE)

        if "uvicorn " in updated and "-m uvicorn" not in updated:
            print("➤ Memperbaiki start.bat agar menggunakan 'python -m uvicorn'...")
            updated = updated.replace("uvicorn ", "python -m uvicorn ")

        if updated != content:
            with open(start_bat, "w", encoding="utf-8") as f:
                f.write(updated)
            print("✔ File start.bat berhasil diperbaiki.")
    except Exception as e:
        print(f"⚠️ Peringatan: Gagal membaca/memperbaiki start.bat. Error: {e}")


def run_application():
    print("--- KALINDO SUKSES - RUNNING LOCALHOST BACKEND ---")
    print(f"➤ Target Directory: {BASE_DIR}")

    if not os.path.isfile(os.path.join(BASE_DIR, "main.py")):
        print(f"❌ ERROR: File main.py tidak ditemukan di: {BASE_DIR}")
        input("Tekan Enter untuk keluar...")
        sys.exit(1)

    check_requirements()
    kill_old_backend_port(BACKEND_PORT)
    install_python_dependencies()
    fix_start_bat()

    start_bat = os.path.join(BASE_DIR, "start.bat")
    if os.path.isfile(start_bat):
        print("➤ Menjalankan start.bat...")
        start_cmd = f'start "START APLIKASI" cmd /k "cd /d "{BASE_DIR}" && start.bat"'
        subprocess.Popen(start_cmd, shell=True)
        print("✔ Terminal start.bat dibuka.")
    else:
        print("➤ Menyalakan server uvicorn langsung...")
        start_cmd = (
            f'start "START APLIKASI" cmd /k "cd /d "{BASE_DIR}" && '
            f'"{sys.executable}" -m uvicorn main:app --host 0.0.0.0 --port {BACKEND_PORT} --reload"'
        )
        subprocess.Popen(start_cmd, shell=True)
        print("✔ Terminal backend dibuka.")

    print(f"\n➤ Cek status backend di browser: http://127.0.0.1:{BACKEND_PORT}/backend-version")
    print("--- PROSES SELESAI ---")


if __name__ == "__main__":
    run_application()
