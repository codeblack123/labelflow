"""Cek setiap rute broker R2 tanpa token: harus 401, bukan 404.

404 berarti rute tidak ada di Worker yang ter-deploy. 401 berarti rute ada
dan penjaga autentikasi bekerja. Dijalankan setelah `wrangler deploy`.
"""

import json
import urllib.error
import urllib.request

BASE = "https://labelflow-r2-broker.jgilbeth92.workers.dev"
ORIGIN = "https://www.labelflow.my.id"

ROUTES = [
    "/upload",
    "/finalize-batch",
    "/batch-links",
    "/download-link",
    "/delete-batch",
]


def probe(path: str) -> None:
    req = urllib.request.Request(
        BASE + path,
        data=b"{}",
        method="POST",
        headers={"Origin": ORIGIN, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            body = res.read()[:160]
            print(f"{path:18} -> {res.status} {body!r}")
    except urllib.error.HTTPError as err:
        body = err.read()[:160]
        acao = err.headers.get("Access-Control-Allow-Origin")
        print(f"{path:18} -> {err.code} ACAO={acao} {body!r}")
    except Exception as err:  # noqa: BLE001 - probe harus tidak pernah crash
        print(f"{path:18} -> ERROR {type(err).__name__}: {err}")


if __name__ == "__main__":
    print("=" * 70)
    for route in ROUTES:
        probe(route)
    print("=" * 70)
