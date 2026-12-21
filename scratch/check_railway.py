import time
import urllib.error
import urllib.request

URLS = [
    "https://web-production-24c99.up.railway.app/backend-version",
    "https://web-production-24c99.up.railway.app/",
]

for u in URLS:
    t = time.time()
    try:
        r = urllib.request.urlopen(u, timeout=30)
        ms = int((time.time() - t) * 1000)
        print("OK", u, r.status, ms, "ms")
        print("  CORS:", r.headers.get("access-control-allow-origin"))
        print("  BODY:", r.read().decode("utf-8", "replace")[:300])
    except urllib.error.HTTPError as e:
        ms = int((time.time() - t) * 1000)
        print("HTTP", e.code, u, ms, "ms")
        print("  BODY:", e.read().decode("utf-8", "replace")[:300])
    except Exception as e:
        ms = int((time.time() - t) * 1000)
        print("ERR", type(e).__name__, u, ms, "ms", e)
