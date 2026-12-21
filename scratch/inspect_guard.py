import io
import re

b = io.open("dist/assets/index-DWrJjbha.js", encoding="utf-8", errors="replace").read()
i = b.find("Server backend produksi tidak merespons")
ctx = b[max(0, i - 900):i + 140]
out = []
out.append("IDX %d" % i)
out.append("CTX " + ctx)
m = re.search(r"isLocalBackend|127\\\.0\\\.0\\\.1\|localhost", b)
out.append("LOCAL_DETECT " + (m.group(0) if m else "none"))
io.open("scratch/guard_ctx.txt", "w", encoding="utf-8").write("\n".join(out))
print("written")
