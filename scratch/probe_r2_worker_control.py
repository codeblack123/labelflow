import urllib.request
import urllib.error

ORIGIN = "https://www.labelflow.my.id"

TARGETS = [
    ("root worker", "https://labelflow-r2-broker.jgilbeth92.workers.dev/"),
    ("health worker", "https://labelflow-r2-broker.jgilbeth92.workers.dev/health"),
    ("worker fiktif di subdomain sama", "https://zzz-tidak-ada-worker-xyz.jgilbeth92.workers.dev/health"),
    ("subdomain fiktif lain", "https://zzz-tidak-ada-worker-xyz.zzzsubdomainxyz.workers.dev/health"),
    ("workers.dev root", "https://workers.dev/"),
]


def probe(label, url):
    req = urllib.request.Request(
        url,
        headers={"Origin": ORIGIN, "User-Agent": "labelflow-probe/1.0"},
        method="GET",
    )
    print("=" * 70)
    print(f"{label}\n  {url}")
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            print("  STATUS", res.status)
            acao = res.headers.get("Access-Control-Allow-Origin")
            print("  ACAO:", acao)
            print("  SERVER:", res.headers.get("Server"))
            print("  BODY:", res.read(200))
    except urllib.error.HTTPError as e:
        print("  STATUS", e.code)
        print("  ACAO:", e.headers.get("Access-Control-Allow-Origin"))
        print("  SERVER:", e.headers.get("Server"))
        print("  BODY:", e.read(200))
    except Exception as e:
        print("  ERROR", type(e).__name__, e)


for label, url in TARGETS:
    probe(label, url)
