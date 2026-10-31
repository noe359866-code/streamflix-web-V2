import re, urllib.request, gzip, json

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def req(url, ref="", data=None, ctype="application/json", accept="*/*"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    body = None
    if data is not None:
        headers["Content-Type"] = ctype
        body = data.encode() if isinstance(data, str) else data
    r = urllib.request.Request(url, data=body, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, "ERR " + str(e)[:150]


B = "https://cubeembed.rpmvid.com"
C = "dkwyp"

# a) POST a la API
for path, body, ct in [
    ("/api/v1/info", json.dumps({"id": C}), "application/json"),
    ("/api/v1/info", "id=%s" % C, "application/x-www-form-urlencoded"),
    ("/api/v1/video", json.dumps({"id": C}), "application/json"),
    ("/api/v1/info?id=%s" % C, "{}", "application/json"),
]:
    st, out = req(B + path, B + "/", body, ct)
    log("POST %-28s %-30s -> %s %s" % (path, ct, st, out.replace("\n", " ")[:120]))

# b) JS del sitio LC
st, html = req("https://www.lacartoons.com/serie/capitulo/318?t=1", "https://www.lacartoons.com/")
scripts = [s for s in re.findall(r'<script[^>]*src="([^"]+)"', html) if s.startswith("/assets/")]
log("\nLC scripts:", scripts)
for s in scripts:
    st, js = req("https://www.lacartoons.com" + s, "https://www.lacartoons.com/", accept="text/javascript")
    log("  %s -> %s (%s chars)" % (s, st, len(js)))
    for needle in ["ok.ru", "rpmvid", "iframe", "capitulo/", "player"]:
        hits = [js[max(0, m.start() - 120):m.start() + 160].replace("\n", " ") for m in list(re.finditer(re.escape(needle), js))[:2]]
        if hits:
            log("   [%s]" % needle, " || ".join(hits)[:600])

# c) variantes de servidor en el capítulo
for q in ["?t=1&s=2", "?t=1&v=2", "?t=1&p=2", "?t=1&servidor=2", "?t=2"]:
    st, h2 = req("https://www.lacartoons.com/serie/capitulo/318" + q, "https://www.lacartoons.com/")
    m = re.search(r'<iframe[^>]*src="([^"]+)"', h2)
    log("\ncap318%-14s -> %s %s" % (q, st, m.group(1) if m else "(sin iframe)"))

# d) ficha: enlaces alternativos
st, ficha = req("https://www.lacartoons.com/serie/48", "https://www.lacartoons.com/")
log("\nficha /serie/48 -> %s (%s chars)" % (st, len(ficha)))
log("  capitulo links con query:", sorted(set(re.findall(r"/serie/capitulo/\d+\?[a-z]+=\d+", ficha)))[:6])
log("  iframes:", re.findall(r'<iframe[^>]*src="([^"]+)"', ficha)[:4])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
