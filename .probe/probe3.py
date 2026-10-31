import re, base64, urllib.request, gzip, time

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", tries=1, wait=8):
    last = (0, url, "ERR")
    for i in range(tries):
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
                html = data.decode("utf-8", "replace")
                if "just a moment" in html.lower() and i + 1 < tries:
                    last = (403, url, html)
                    time.sleep(wait)
                    continue
                return r.status, r.geturl(), html
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            last = (e.code, url, body)
            if "just a moment" in body.lower() and i + 1 < tries:
                time.sleep(wait)
                continue
            return last
        except Exception as e:
            last = (0, url, "ERR " + str(e))
            time.sleep(wait)
    return last


def show(name, url, ref="", tries=1):
    st, final, html = get(url, ref, tries)
    log("\n=== %s -> %s %s (%s chars)" % (name, st, final, len(html)))
    if "just a moment" in html.lower():
        log("  !! CLOUDFLARE CHALLENGE")
    return st, final, html


def around(html, needle, before=120, after=500, limit=3, regex=False):
    out = []
    it = re.finditer(needle if regex else re.escape(needle), html, re.I)
    for m in list(it)[:limit]:
        out.append(html[max(0, m.start() - before):m.start() + after].replace("\n", " ").replace("\r", " "))
    return out


# ---------------- INFINITYANIME: servidores ----------------
st, final, html = show("IA ep1", "https://infinityanime.net/black-clover-2nd-season/episodio-1/")
log("  fs-server tags:", re.findall(r"<[^>]*class=\"[^\"]*fs-server[^\"]*\"[^>]{0,240}", html)[:8])
log("  data-embed:", re.findall(r'data-(?:embed|player|src|server|url|lang|code)="[^"]{0,160}"', html)[:20])
for s in around(html, "fs-servers__row", 60, 700, 2):
    log("  ROW:", s[:760])
log("  script json?", re.findall(r"<script[^>]*type=\"application/json\"[^>]*>.{0,200}", html)[:3])
log("  ajax actions:", sorted(set(re.findall(r"action['\"]?\s*[:=]\s*['\"]([a-z_]{4,40})['\"]", html)))[:20])
for s in around(html, "fs-watch\"", 200, 400, 1):
    log("  WATCH:", s[:620])
log("  season links:", re.findall(r'href="[^"]*temporada[^"]*"', html)[:5])

st, final, html = show("IA ep2", "https://infinityanime.net/black-clover-2nd-season/episodio-2/")
log("  frame:", re.findall(r'<iframe id="fs-player-frame"[^>]{0,200}', html)[:2])
log("  fs-server tags:", re.findall(r"<[^>]*class=\"[^\"]*fs-server[^\"]*\"[^>]{0,200}", html)[:6])

st, final, html = show("IA detail eps", "https://infinityanime.net/black-clover-2nd-season/")
log("  eprow:", re.findall(r'<a class="fs-eprow"[^>]{0,160}', html)[:6])
log("  season btns:", re.findall(r'<button[^>]*fs-season-btn[^>]{0,160}', html)[:6])
log("  temporada param:", re.findall(r"[?&](temporada|season|t)=\d+", html)[:5])

# ---------------- ANIMEJARA (con reintentos por CF) ----------------
st, final, html = show("AJ catalogo", "https://animejara.com/catalogo/?q=naruto", tries=3)
if st == 200:
    for s in around(html, 'href="https://animejara.com/anime/naruto"', 700, 900, 1):
        log("  CARD:", s[:1500])
    log("  links:", list(dict.fromkeys(re.findall(r'href="(https://animejara\.com/(?:anime|movie)/[^"]+)"', html)))[:6])

st, final, html = show("AJ detail", "https://animejara.com/anime/naruto/", tries=3)
if st == 200:
    for s in around(html, "TEMPORADAS_DATA", 60, 900, 1):
        log("  TEMP:", s[:950])
    log("  ep hrefs:", list(dict.fromkeys(re.findall(r'href="(https://animejara\.com/episode/[^"]+)"', html)))[:6])

st, final, html = show("AJ episode", "https://animejara.com/episode/naruto-1x1/", tries=3)
if st == 200:
    for s in around(html, "const enlaces", 40, 1100, 1):
        log("  ENLACES:", s[:1150])
    for s in around(html, "botones-idioma", 80, 800, 1):
        log("  IDIOMAS:", s[:880])
    log("  iframe:", re.findall(r"<iframe[^>]{0,260}", html)[:4])

# ---------------- LATANIME: búsqueda alternativa ----------------
st, final, html = show("LAT search retry", "https://latanime.org/buscar?q=black", tries=2)
if st == 200:
    log("  RES:", [s[:300] for s in around(html, "seriedetails", 150, 300, 2)])
st, final, html = show("LAT animes list", "https://latanime.org/animes?letra=B")
log("  seriedetails:", re.findall(r'<div class="seriedetails">.{0,200}', html)[:2])
st, final, html = show("LAT ep (data-key)", "https://latanime.org/ver/black-clover-latino-episodio-1")
for s in around(html, 'class="player"', 40, 300, 1):
    log("  KEY:", s[:340])

# ---------------- hosts de embed: ¿dan HLS? ----------------
st, final, html = show("filemoon", "https://filemoon.sx/e/e874s2obtx9d", "https://latanime.org/")
log("  m3u8:", re.findall(r"https?:[^\"' ]{0,120}\.m3u8[^\"' ]*", html)[:4])
log("  size hint:", html.count("packer"), html.count("eval(function(p,a,c,k,e,d)"))

st, final, html = show("byseraguci (IA filemoon clone)", "https://byseraguci.com/e/iwyc8pami63f", "https://infinityanime.net/")
log("  m3u8:", re.findall(r"https?:[^\"' ]{0,120}\.m3u8[^\"' ]*", html)[:4])
log("  packer:", html.count("eval(function(p,a,c,k,e,d)"), "sources:", html.count("sources"))

st, final, html = show("multiplayer streamhj", "https://multiplayer.streamhj.top/player/multiplayer/embed1.php?idanime=2087&idcapitulo=1", "https://animejara.com/")
log("  playVideo:", re.findall(r"playVideo\([^)]{0,200}", html)[:6])
log("  servers li:", re.findall(r"<li[^>]{0,120}(?:onclick|data-)[^>]{0,200}", html)[:6])
log("  m3u8:", re.findall(r"https?:[^\"' ]{0,120}\.m3u8[^\"' ]*", html)[:4])
log("  iframes:", re.findall(r"<iframe[^>]{0,240}", html)[:4])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
