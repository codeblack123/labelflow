import json
import urllib.request
import urllib.error

BASE = "https://labelflow-r2-broker.jgilbeth92.workers.dev"
ORIGIN = "https://www.labelflow.my.id"


def probe(label, method, path, headers=None, body=None):
    url = BASE + path
    hdrs = {"Origin": ORIGIN, "User-Agent": "labelflow-probe/1.0"}
    if headers:
        hdrs.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    print("=" * 70)
    print(f"{label}: {method} {path}")
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            print("STATUS", res.status)
            for k, v in res.getheaders():
                if k.lower().startswith(("access-control", "content-type", "cf-", "server", "vary")):
                    print(f"  {k}: {v}")
            raw = res.read(400)
            print("BODY", raw[:400])
    except urllib.error.HTTPError as e:
        print("STATUS", e.code)
        for k, v in e.headers.items():
            if k.lower().startswith(("access-control", "content-type", "cf-", "server", "vary")):
                print(f"  {k}: {v}")
        print("BODY", e.read(400))
    except Exception as e:
        print("ERROR", type(e).__name__, e)


probe("PREFLIGHT auth/session", "OPTIONS", "/auth/session", {
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "content-type",
})
probe("HEALTH", "GET", "/health")
probe("POST auth/session (dummy)", "POST", "/auth/session", None, {"username": "probe@labelflow.com", "password": "x"})
probe("PREFLIGHT upload", "OPTIONS", "/upload", {
    "Access-Control-Request-Method": "PUT",
    "Access-Control-Request-Headers": "authorization,content-type,x-history-id",
})
