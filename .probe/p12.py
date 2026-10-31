import re, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="https://cubeembed.rpmvid.com/", accept="*/*", want_headers=False):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
        headers["Origin"] = "https://cubeembed.rpmvid.com"
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, dict(res.headers), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers or {}), e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, {}, "ERR " + str(e)


st, hd, body = get("https://cubeembed.rpmvid.com/api/v1/info?id=dkwyp")
log("== info headers:")
for k, v in hd.items():
    log("   %s: %s" % (k, v))
log("   body len", len(body))

st, hd, js = get("https://cubeembed.rpmvid.com/assets/index-B82x0F06.js", "https://cubeembed.rpmvid.com/", "text/javascript")
log("\n== bundle %s %s chars" % (st, len(js)))

# 1) todos los usos de importKey / subtle
for m in re.finditer(r"crypto\.subtle|subtle\.(?:importKey|decrypt)|importKey\(", js):
    log("\n-- %s @%s" % (js[m.start():m.start() + 22], m.start()))
    log("   ", js[max(0, m.start() - 300):m.start() + 320].replace("\n", " "))

# 2) arrays de bytes literales de 16 o 32 posiciones
for m in re.finditer(r"Uint8Array\(\[([0-9,\s]{20,200})\]\)", js):
    nums = [n for n in m.group(1).split(",") if n.strip()]
    if len(nums) in (16, 24, 32):
        log("\n-- bytes[%d] @%s: %s" % (len(nums), m.start(), js[max(0, m.start() - 260):m.start() + 220].replace("\n", " ")))

# 3) cómo se procesa la respuesta de info
for needle in ["/api/v1/video?id=", "/api/v1/info?id="]:
    for m in re.finditer(re.escape(needle), js):
        log("\n-- uso %s @%s" % (needle, m.start()))
        log("   ", js[max(0, m.start() - 700):m.start() + 700].replace("\n", " "))

# 4) download-page-link.js
st, hd, dl = get("https://cubeembed.rpmvid.com/download-page-link.js", "https://cubeembed.rpmvid.com/", "text/javascript")
log("\n== download-page-link.js %s %s chars\n%s" % (st, len(dl), dl[:1500]))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
