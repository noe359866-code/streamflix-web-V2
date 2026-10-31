import re, urllib.request, gzip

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


def around(html, needle, before=120, after=500, limit=3, regex=False):
    out = []
    it = re.finditer(needle if regex else re.escape(needle), html, re.I)
    for m in list(it)[:limit]:
        out.append(html[max(0, m.start() - before):m.start() + after].replace("\n", " ").replace("\r", " "))
    return out


def counts(html):
    low = html.lower()
    pats = ['iframe', 'm3u8', 'data-sv', 'dooplay_player_option', 'play-video', 'data-player',
            'data-embed', 'data-post', 'data-nume', 'admin-ajax', 'new-servers', 'sources:',
            'application/ld+json', 'numerando', 'episodiotitle', 'fs-eprow', 'temporada',
            'nombre-serie', 'listas-de-episodion']
    return {p: low.count(p) for p in pats if low.count(p)}


# ================= LACARTOONS =================
st, final, home = show("LC home", "https://www.lacartoons.com/")
log("  counts:", counts(home))
log("  forms:", re.findall(r"<form[^>]{0,300}", home)[:3])
log("  inputs:", re.findall(r"<input[^>]{0,200}", home)[:8])
log("  serie links:", list(dict.fromkeys(re.findall(r'href="(/serie/[^"]+)"', home)))[:5])
log("  nombre-serie:", re.findall(r'nombre-serie[^>]*>([^<]{2,60})', home)[:5])
log("  pagination:", re.findall(r'href="([^"]*page=\d+[^"]*)"', home)[:3])

st, final, s = show("LC search", "https://www.lacartoons.com/?Titulo=dragon")
log("  counts:", counts(s))
log("  serie links:", list(dict.fromkeys(re.findall(r'href="(/serie/[^"]+)"', s)))[:8])
for x in around(s, "nombre-serie", 400, 200, 2):
    log("  CARD:", x[:600])

st, final, d = show("LC serie 1", "https://www.lacartoons.com/serie/1")
log("  counts:", counts(d))
log("  listas-de-episodion:", re.findall(r'listas-de-episodion[^>]{0,200}', d)[:3])
log("  ep links:", list(dict.fromkeys(re.findall(r'href="(/[^"]*(?:capitulo|episodio|ver)[^"]*)"', d)))[:6])
for x in around(d, "listas-de-episodion", 100, 900, 1):
    log("  EPS:", x[:1000])
log("  next:", re.findall(r'next"\s+href="([^"]+)"', d)[:2])

# ================= DANIMADOS =================
st, final, dh = show("DM home", "https://danimados.cc/")
log("  counts:", counts(dh))
log("  forms:", re.findall(r"<form[^>]{0,240}", dh)[:3])
log("  series links:", list(dict.fromkeys(re.findall(r'href="(https://danimados\.cc/series/[^"]+)"', dh)))[:4])

st, final, dm = show("DM search", "https://danimados.cc/?s=iron+man")
log("  counts:", counts(dm))
log("  series links:", list(dict.fromkeys(re.findall(r'href="(https://danimados\.cc/series/[^"]+)"', dm)))[:8])
for x in around(dm, 'class="thumbnail', 80, 500, 2):
    log("  CARD:", x[:600])

st, final, dd = show("DM serie", "https://danimados.cc/series/iron-man/")
log("  counts:", counts(dd))
log("  episodios links:", list(dict.fromkeys(re.findall(r'https://danimados\.cc/episodios/[^"\']+', dd)))[:6])
log("  season spans:", re.findall(r'<span[^>]*class="[^"]*title[^"]*"[^>]*>[^<]{0,40}', dd)[:3])

st, final, de = show("DM episodio", "https://danimados.cc/episodios/iron-man-1x1/", "https://danimados.cc/series/iron-man/")
log("  counts:", counts(de))
for pat in ("new-servers", "dooplay_player_option", "data-sv", "iframe", "player", "data-post"):
    for x in around(de, pat, 160, 500, 2):
        log("  [%s] %s" % (pat, x[:700]))
log("  iframes:", re.findall(r"<iframe[^>]{0,300}", de)[:5])
log("  scripts vars:", re.findall(r"(?:var|let|const)\s+\w+\s*=\s*[\[{][^;]{0,200}", de)[:6])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:150000])
