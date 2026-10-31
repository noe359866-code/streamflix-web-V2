import re, urllib.request, gzip, json

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="application/json,*/*"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
        headers["Origin"] = "https://cubeembed.rpmvid.com"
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


CODES = ["dkwyp", "fm8vz"]
for code in CODES:
    for path in ["/api/v1/info?id=%s" % code, "/api/v1/info?code=%s" % code, "/api/v1/info/%s" % code]:
        st, final, body = get("https://cubeembed.rpmvid.com" + path, "https://cubeembed.rpmvid.com/")
        log("\n=== %s -> %s (%s chars)" % (path, st, len(body)))
        log("  ", body.replace("\n", " ")[:700])
        if st == 200 and ("m3u8" in body or '"url"' in body):
            break

# todos los literales /api/v1
st, final, js = get("https://cubeembed.rpmvid.com/assets/index-B82x0F06.js", "https://cubeembed.rpmvid.com/", "text/javascript,*/*")
if st == 200:
    log("\n=== api literales v1:", sorted(set(re.findall(r'["\'`](/api/v1/[^"\'`]{1,60})["\'`]', js)))[:20])
    log("=== otros paths:", sorted(set(re.findall(r'["\'`](/(?:api|gg|s|d|v)/[^"\'`]{1,50})["\'`]', js)))[:25])
    i = js.find("/api/v1/info?id=")
    log("=== contexto:", js[max(0, i - 500):i + 500])
    # cabeceras/params que usa
    log("=== headers:", sorted(set(re.findall(r'["\'](x-[a-z-]{3,30}|authorization|token|referer)["\']', js, re.I)))[:12])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
