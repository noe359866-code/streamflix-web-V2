import re, base64, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref=""):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.5",
        **({"Referer": ref} if ref else {}),
    })
    try:
        with urllib.request.urlopen(req, timeout=35) as r:
            data = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                data = gzip.decompress(data)
            return r.status, r.geturl(), data.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, url, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, url, "ERR " + str(e)


def show(name, url, ref=""):
    st, final, html = get(url, ref)
    log("\n=== %s -> %s %s (%s chars)" % (name, st, final, len(html)))
    if "just a moment" in html.lower():
        log("  !! CLOUDFLARE CHALLENGE")
    return st, final, html


def around(html, needle, before=120, after=500, limit=3):
    out = []
    for m in list(re.finditer(re.escape(needle), html, re.I))[:limit]:
        out.append(html[max(0, m.start() - before):m.start() + after].replace("\n", " ").replace("\r", " "))
    return out


# ---------------- LATANIME ----------------
st, final, html = show("LAT detail", "https://latanime.org/anime/black-clover-latino")
for s in around(html, "<h2", 60, 160, 2):
    log("  H2:", s[:220])
for s in around(html, "my-2", 60, 260, 2):
    log("  P:", s[:320])
for s in around(html, "data-player", 160, 260, 4):
    log("  PLAYER:", s[:420])
eps = re.findall(r'href="([^"]*/ver/[^"]+)"', html)
log("  eps:", len(eps), eps[:6])

st, final, html = show("LAT episode", "https://latanime.org/ver/black-clover-latino-episodio-1", "https://latanime.org/anime/black-clover-latino")
for s in around(html, "data-player", 200, 200, 6):
    log("  PLAYER:", s[:420])
for m in list(re.finditer(r'data-player="([^"]+)"', html))[:6]:
    v = m.group(1)
    try:
        dec = base64.b64decode(v + "=" * (-len(v) % 4)).decode("utf-8", "replace")
    except Exception:
        dec = "ERR"
    log("  b64:", v[:60], "->", dec[:140])
log("  play-video count:", len(re.findall(r"play-video", html)))

st, final, html = show("LAT search", "https://latanime.org/buscar?q=black")
for s in around(html, "/anime/", 200, 200, 3):
    log("  RES:", s[:400])

# ---------------- ANIMEJARA ----------------
st, final, html = show("AJ catalogo", "https://animejara.com/catalogo/?q=naruto")
links = re.findall(r'href="(https://animejara\.com/(?:anime|movie)/[^"]+)"', html)
log("  links:", len(set(links)), list(dict.fromkeys(links))[:5])
for s in around(html, 'href="https://animejara.com/anime/naruto', 400, 700, 1):
    log("  CARD:", s[:1000])

st, final, html = show("AJ detail", "https://animejara.com/anime/naruto")
for s in around(html, "TEMPORADAS_DATA", 40, 700, 1):
    log("  TEMP:", s[:800])
for s in around(html, "episodio-", 140, 200, 4):
    log("  EP:", s[:340])
log("  season tabs:", re.findall(r'data-season="(\d+)"', html)[:8])

st, final, html = show("AJ episode", "https://animejara.com/episode/naruto-1x1")
for s in around(html, "const enlaces", 30, 900, 1):
    log("  ENLACES:", s[:950])
for s in around(html, "iframe-video", 200, 260, 2):
    log("  IFRAME:", s[:480])
for s in around(html, "botones-idioma", 100, 600, 1):
    log("  IDIOMAS:", s[:700])

st, final, html = show("AJ wp-json types", "https://animejara.com/wp-json/wp/v2/types")
log("  types:", re.findall(r'"rest_base":"([^"]+)"', html)[:20])

# ---------------- INFINITYANIME ----------------
st, final, html = show("IA episode", "https://infinityanime.net/black-clover-2nd-season/episodio-1/")
for s in around(html, "fs-player-frame", 260, 220, 2):
    log("  FRAME:", s[:500])
for s in around(html, "data-url", 200, 240, 4):
    log("  DATAURL:", s[:460])
for s in around(html, "server", 120, 300, 5):
    log("  SERVER:", s[:420])
log("  iframes:", re.findall(r"<iframe[^>]{0,300}", html)[:4])
log("  m3u8:", re.findall(r"https?://[^\"\' ]+\.m3u8[^\"\' ]*", html)[:3])

st, final, html = show("IA detail", "https://infinityanime.net/black-clover-2nd-season/")
for s in around(html, "episodio-1", 320, 240, 3):
    log("  EP:", s[:580])
for s in around(html, "episodios", 120, 400, 3):
    log("  EPS:", s[:540])

st, final, html = show("IA search", "https://infinityanime.net/directorio/?s_keyword=black")
links = re.findall(r'href="(https://infinityanime\.net/[^"/]+/)"', html)
log("  links:", list(dict.fromkeys(links))[:8])
for s in around(html, "result", 80, 400, 3):
    log("  RES:", s[:480])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
