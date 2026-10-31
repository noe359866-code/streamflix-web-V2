import re, urllib.request, gzip, json

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def req(url, ref="", data=None, ajax=False):
    headers = {
        "User-Agent": UA,
        "Accept": "text/html,application/json,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "es-ES,es;q=0.9",
    }
    if ref:
        headers["Referer"] = ref
    if ajax:
        headers["X-Requested-With"] = "XMLHttpRequest"
    body = None
    if data is not None:
        body = data.encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    r = urllib.request.Request(url, headers=headers, data=body)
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


def show(name, url, ref=""):
    st, final, html = req(url, ref)
    log("\n=== %s -> %s %s (%s chars)" % (name, st, final, len(html)))
    if "just a moment" in html.lower():
        log("  !! CLOUDFLARE CHALLENGE")
    return st, final, html


def around(html, needle, before=150, after=600, limit=2, regex=False):
    out = []
    for m in list(re.finditer(needle if regex else re.escape(needle), html, re.I))[:limit]:
        out.append(html[max(0, m.start() - before):m.start() + after].replace("\n", " ").replace("\r", " "))
    return out


# ---------------- LACARTOONS: página de capítulo ----------------
st, final, ep = show("LC capitulo 1 t1", "https://www.lacartoons.com/serie/capitulo/1?t=1", "https://www.lacartoons.com/serie/1")
log("  iframes:", re.findall(r"<iframe[^>]{0,300}", ep)[:6])
log("  sources:", around(ep, "sources:", 200, 400, 2))
log("  m3u8:", re.findall(r"https?:[^\"'\s]+\.m3u8[^\"'\s]*", ep)[:3])
log("  opts:", re.findall(r"<option[^>]{0,160}>[^<]{0,60}", ep)[:8])
log("  season links:", re.findall(r'href="([^"]*capitulo[^"]*t=\d+[^"]*)"', ep)[:8])
log("  title:", re.findall(r"<title>([^<]{0,120})", ep)[:1])
log("  h1/h2:", re.findall(r"<h[12][^>]*>([\s\S]{0,100}?)</h[12]>", ep)[:3])

st, final, ep2 = show("LC capitulo 5 t1", "https://www.lacartoons.com/serie/capitulo/5?t=1")
log("  iframes:", re.findall(r"<iframe[^>]{0,300}", ep2)[:4])

# ¿hay varias temporadas? ficha de una serie con temporadas
st, final, s2 = show("LC serie 41 (Dragon Ball Z)", "https://www.lacartoons.com/serie/41")
log("  temporadas:", re.findall(r"Temporada\s*\d+", s2)[:8])
log("  t params:", sorted(set(re.findall(r"capitulo/\d+\?t=(\d+)", s2)))[:8])
log("  ep count:", len(set(re.findall(r"capitulo/(\d+)\?t=\d+", s2))))

# ---------------- DANIMADOS: API del reproductor ----------------
POST = "48381"
for path in [
    "https://danimados.cc/wp-json/dooplayer/v2/%s/tv/1" % POST,
    "https://danimados.cc/wp-json/dooplay/v2/%s/tv/1" % POST,
]:
    st, final, body = show("DM REST " + path.split("/wp-json/")[1], path, "https://danimados.cc/episodios/iron-man-1x1/")
    log("  body:", body.replace("\n", " ")[:600])

st, final, aj = req(
    "https://danimados.cc/wp-admin/admin-ajax.php",
    ref="https://danimados.cc/episodios/iron-man-1x1/",
    data="action=doo_player_ajax&post=%s&nume=1&type=tv" % POST,
    ajax=True,
)
log("\n=== DM admin-ajax doo_player_ajax -> %s (%s chars)" % (st, len(aj)))
log("  body:", aj.replace("\n", " ")[:700])

# opciones del reproductor en la página
st, final, de = show("DM episodio (opciones)", "https://danimados.cc/episodios/iron-man-1x1/")
for m in re.findall(r"<li[^>]*dooplay_player_option[^>]*>", de)[:6]:
    log("  OPT:", m[:260])
log("  numerando:", re.findall(r"numerando[^>]*>([^<]{0,30})", de)[:6])
log("  episodio links en ficha:", re.findall(r"/episodios/[a-z0-9-]+-\d+x\d+/", de)[:5])
log("  seasons select:", re.findall(r"<option[^>]*value=\"[^\"]*season[^\"]*\"[^>]*>[^<]{0,40}", de)[:4])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:150000])
