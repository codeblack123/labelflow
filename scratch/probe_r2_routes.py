"""Cek setiap rute broker R2 tanpa token: harus 401, bukan 404.

404 berarti rute tidak ada di Worker yang ter-deploy. 401 berarti rute ada
dan penjaga autentikasi bekerja. Dijalankan setelah `wrangler deploy`.
"""

import json
import urllib.error
import urllib.request

BASE = "https://labelflow-r2-broker.jgilbeth92.workers.dev"
ORIGIN = "https://www.labelflow.my.id"

# Pasangan metode dan path harus sama dengan yang dipakai src/utils/r2Storage.ts
# dan dengan tabel rute di r2-worker/src/index.ts.
ROUTES = [
    ("PUT", "/upload"),
    ("POST", "/batch/finalize"),
    ("POST", "/batch-links"),
    ("POST", "/download-link"),
    ("DELETE", "/batch"),
]


def probe(method: str, path: str) -> None:
    req = urllib.request.Request(
        BASE + path,
        data=b"{}",
        method=method,
        headers={
            "Origin": ORIGIN,
            "Content-Type": "application/json",
            # Cloudflare memblokir User-Agent bawaan Python (error 1010) sebelum
            # permintaan sampai ke Worker, jadi probe harus memakai UA sendiri.
            "User-Agent": "labelflow-probe/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            body = res.read()[:160]
            print(f"{method:6} {path:18} -> {res.status} {body!r}")
    except urllib.error.HTTPError as err:
        body = err.read()[:160]
        acao = err.headers.get("Access-Control-Allow-Origin")
        print(f"{method:6} {path:18} -> {err.code} ACAO={acao} {body!r}")
    except Exception as err:  # noqa: BLE001 - probe harus tidak pernah crash
        print(f"{method:6} {path:18} -> ERROR {type(err).__name__}: {err}")


if __name__ == "__main__":
    print("=" * 70)
    for route_method, route_path in ROUTES:
        probe(route_method, route_path)
    print("=" * 70)
