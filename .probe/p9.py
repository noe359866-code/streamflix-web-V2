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
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, "ERR " + str(e)


# 1) cuántos capítulos siguen con ok.ru
ok = cube = none = 0
for cid in list(range(318, 330)) + list(range(2864, 2876)):
    st, html = get("https://www.lacartoons.com/serie/capitulo/%d?t=1" % cid, "https://www.lacartoons.com/")
    m = re.search(r'<iframe[^>]*src="([^"]+)"', html)
    src = m.group(1) if m else "(sin iframe)"
    if "ok.ru" in src:
        ok += 1
    elif "cubeembed" in src:
        cube += 1
    elif not m:
        none += 1
    log("cap %s -> %s %s" % (cid, st, src))
log("\nRESUMEN ok=%s cube=%s siniframe=%s" % (ok, cube, none))

# 2) bundle: cómo descifra
st, js = get("https://cubeembed.rpmvid.com/assets/index-B82x0F06.js", "https://cubeembed.rpmvid.com/", "text/javascript,*/*")
log("\n=== bundle %s (%s)" % (st, len(js)))
for needle in ["/api/v1/video?id=", "/api/v1/info?id="]:
    i = js.find(needle)
    log("\n--- contexto %s ---" % needle)
    log(js[max(0, i - 1200):i + 1800])

for needle in ["atob(", "fromCharCode", "parseInt(", "slice(0,16)", "substring(0,16)", "CryptoJS", "importKey"]:
    n = len(re.findall(re.escape(needle), js))
    log("\n%s: %s hits" % (needle, n))
    for m in list(re.finditer(re.escape(needle), js))[:2]:
        log("   ...", js[max(0, m.start() - 220):m.start() + 260].replace("\n", " "))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
