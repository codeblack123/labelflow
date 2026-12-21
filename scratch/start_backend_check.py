import os
import subprocess
import sys
import time
import urllib.request

SERVER_DIR = r"C:\Users\jgilb\OneDrive\Dokumen\script\shipping-label-customizer"
LOG = os.path.join(SERVER_DIR, "uvicorn_out.log")
URL = "http://127.0.0.1:8001/backend-version"

ps = (
    "Get-NetTCPConnection -LocalPort 8001 -ErrorAction SilentlyContinue | "
    "Select-Object -ExpandProperty OwningProcess -Unique | "
    "ForEach-Object { if ($_ -gt 0) { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } }"
)
subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True)
time.sleep(1)

log = open(LOG, "w", encoding="utf-8", errors="replace")
proc = subprocess.Popen(
    [sys.executable, "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8001"],
    cwd=SERVER_DIR,
    stdout=log,
    stderr=subprocess.STDOUT,
    creationflags=0x00000008 | 0x00000200,
)
print("SPAWNED pid", proc.pid, "cwd", SERVER_DIR)

ok = False
for i in range(45):
    time.sleep(1)
    try:
        with urllib.request.urlopen(URL, timeout=3) as r:
            body = r.read().decode("utf-8", "replace")
            print("HTTP", r.status, body[:400])
            ok = True
            break
    except Exception as e:
        if i % 5 == 0:
            print("wait", i, type(e).__name__)

print("RESULT", "UP" if ok else "DOWN")
log.flush()
try:
    with open(LOG, "r", encoding="utf-8", errors="replace") as f:
        print("--- LOG TAIL ---")
        print(f.read()[-2500:])
except Exception as e:
    print("log read failed", e)
