import re, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref=""):
    headers = {"User-Agent": UA, "Accept": "text/html,application/json,*/*;q=0.8", "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, url, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, url, "ERR " + str(e)


# 1) qué iframes monta LACartoons según el capítulo
for path in ["/serie/capitulo/2864?t=1", "/serie/capitulo/318?t=1", "/serie/capitulo/1?t=1", "/serie/capitulo/5?t=1"]:
    st, final, html = get("https://www.lacartoons.com" + path, "https://www.lacartoons.com/serie/41")
    ifr = re.findall(r"<iframe[^>]*src=\"([^\"]+)\"", html)
    log("\n=== LC %s -> %s | iframes: %s" % (path, st, ifr[:4]))

# 2) el player cubeembed
st, final, cube = get("https://cubeembed.rpmvid.com/", "https://www.lacartoons.com/")
log("\n=== cubeembed raiz -> %s (%s)" % (st, len(cube)))
log("  first:", cube.replace("\n", " ")[:300])

for path in ["/embed/1392690399817", "/e/1392690399817", "/video/1392690399817"]:
    st, final, body = get("https://cubeembed.rpmvid.com" + path, "https://www.lacartoons.com/")
    log("\n=== cubeembed %s -> %s (%s chars)" % (path, st, len(body)))
    log("  m3u8:", re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", body)[:3])
    log("  mp4:", re.findall(r"https?://[^\"'\s\\]+\.mp4[^\"'\s\\]*", body)[:2])
    log("  keys:", sorted(set(re.findall(r'"(file|sources|src|url|hls|video_url|stream_url|link)"', body)))[:8])
    log("  first:", body.replace("\n", " ")[:400])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
