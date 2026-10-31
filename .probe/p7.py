import re, urllib.request, gzip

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


C = "dkwyp"
for path in ["/api/v1/video?id=%s" % C, "/api/v1/download?id=%s" % C, "/api/v1/player?t=%s" % C,
             "/api/v1/folder?id=%s" % C, "/api/v1/info?id=%s&subs=1" % C]:
    st, final, body = get("https://cubeembed.rpmvid.com" + path, "https://cubeembed.rpmvid.com/")
    log("\n=== %s -> %s (%s)" % (path, st, len(body)))
    log("  ", body.replace("\n", " ")[:260])

st, final, js = get("https://cubeembed.rpmvid.com/assets/index-B82x0F06.js", "https://cubeembed.rpmvid.com/", "text/javascript,*/*")
log("\n=== bundle %s (%s chars)" % (st, len(js)))

for needle in ["AES", "decrypt", "CryptoJS", "encrypt", "Utf8", "CBC", "Pkcs7", "iv"]:
    idxs = [m.start() for m in re.finditer(needle, js)][:3]
    log("\n-- %s (%s hits)" % (needle, len([m for m in re.finditer(needle, js)])))
    for i in idxs:
        log("   ...", js[max(0, i - 160):i + 200].replace("\n", " "))

# literales tipo clave (16/24/32 chars hex o base64) cerca de 'info?id='
for m in re.finditer(r'["\'`]([A-Za-z0-9+/=_-]{16,44})["\'`]', js):
    s = m.group(1)
    if len(s) in (16, 24, 32, 43, 44) and re.search(r"\d", s) and re.search(r"[A-Za-z]", s):
        ctx = js[max(0, m.start() - 80):m.start() + 80].replace("\n", " ")
        if any(k in ctx for k in ("AES", "decrypt", "key", "iv", "crypt")):
            log("\nKEY? %s (%s)  ctx: %s" % (s, len(s), ctx[:200]))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
