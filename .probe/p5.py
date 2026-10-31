import re, urllib.request, gzip, json

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,*/*;q=0.8"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=40) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, url, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, url, "ERR " + str(e)


CODE = "dkwyp"
st, final, shell = get("https://cubeembed.rpmvid.com/")
log("=== shell %s (%s chars)" % (st, len(shell)))
log("  ", shell.replace("\n", " ")[:600])
scripts = re.findall(r'<script[^>]*src="([^"]+)"', shell)
log("  scripts:", scripts)

bundle_url = None
for s in scripts:
    if s.startswith("/"):
        s = "https://cubeembed.rpmvid.com" + s
    if "cloudflareinsights" in s:
        continue
    bundle_url = s
    break

if bundle_url:
    st, final, js = get(bundle_url, "https://cubeembed.rpmvid.com/", "text/javascript,*/*")
    log("\n=== bundle %s -> %s (%s chars)" % (bundle_url, st, len(js)))
    apis = sorted(set(re.findall(r'["\'`](/api/[a-zA-Z0-9/_\-.{}$:]{1,60})["\'`]', js)))
    log("  /api/ literales:", apis[:25])
    log("  fetch( :", re.findall(r"fetch\(([^)]{0,90})\)", js)[:10])
    log("  hostnames:", sorted(set(re.findall(r"https?://[a-z0-9.-]+", js)))[:15])
    keys = sorted(set(re.findall(r'["\'`]([a-z_]{3,24})["\'`]\s*:', js)))
    log("  claves json:", [k for k in keys if k in ("code", "file", "url", "src", "hls", "sources", "stream", "video", "embed", "data", "id")][:20])
    idx = js.find("/api/")
    if idx > 0:
        log("  contexto api:", js[max(0, idx - 300):idx + 300])

# intentos directos
for path in [
    "/api/video/%s" % CODE,
    "/api/v1/video/%s" % CODE,
    "/api/videos/%s" % CODE,
    "/api/embed/%s" % CODE,
    "/api/source/%s" % CODE,
    "/api/stream/%s" % CODE,
    "/api/e/%s" % CODE,
    "/api/file/%s" % CODE,
    "/api/%s" % CODE,
    "/%s.json" % CODE,
]:
    st, final, body = get("https://cubeembed.rpmvid.com" + path, "https://cubeembed.rpmvid.com/", "application/json,*/*")
    ok = "m3u8" in body or '"url"' in body or '"file"' in body
    if st == 200 or ok:
        log("\n=== %s -> %s (%s)" % (path, st, len(body)))
        log("  ", body.replace("\n", " ")[:400])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
