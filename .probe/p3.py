import re, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref=""):
    headers = {"User-Agent": UA, "Accept": "text/html,*/*;q=0.8", "Accept-Language": "es-ES,es;q=0.9"}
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


def show(name, url, ref=""):
    st, final, html = get(url, ref)
    log("\n=== %s -> %s %s (%s chars)" % (name, st, final, len(html)))
    return st, final, html


# ---------- DANIMADOS: películas ----------
st, final, pel = show("DM /peliculas/", "https://danimados.cc/peliculas/")
log("  movie links:", list(dict.fromkeys(re.findall(r'https://danimados\.cc/peliculas/[^"\']+', pel)))[:5])
log("  result-item:", pel.count("result-item"), "| dooplay opt:", pel.count("dooplay_player_option"))
log("  nav:", re.findall(r'<a[^>]*href="([^"]*)"[^>]*>\s*(?:Pel[ií]culas|Series)', pel)[:4])

# ficha con varias temporadas
st, final, m2 = show("DM serie 2 temporadas", "https://danimados.cc/series/iron-man-aventuras-de-hierro/")
eps = re.findall(r'/episodios/iron-man-aventuras-de-hierro-(\d+)x(\d+)/', m2)
log("  SxE:", eps[:6], "total", len(eps))
log("  temporadas:", re.findall(r"Temporada\s*\d+", m2)[:6])
log("  season links:", re.findall(r'href="([^"]*temporada[^"]*)"', m2)[:4])

# tarjeta de resultados (para el parser)
st, final, sr = show("DM search cards", "https://danimados.cc/?s=scooby")
for m in re.findall(r'<div class="result-item">[\s\S]{0,700}?</article>', sr)[:2]:
    log("  CARD:", m.replace("\n", " ")[:700])
log("  pagination:", re.findall(r'href="([^"]*page/\d+[^"]*)"', sr)[:3])

# ---------- LACARTOONS ----------
st, final, lc = show("LC categoria 1", "https://www.lacartoons.com/?Categoria_id=1")
log("  nombre-serie:", re.findall(r'nombre-serie[^>]*>([^<]{2,60})', lc)[:6])
log("  pagination:", re.findall(r'href="([^"]*page=\d+[^"]*)"', lc)[:3])

st, final, lc2 = show("LC busqueda vacía", "https://www.lacartoons.com/?Titulo=zzzzznoexiste")
log("  nombre-serie:", re.findall(r'nombre-serie[^>]*>([^<]{2,60})', lc2)[:4])
log("  aviso:", re.findall(r'(No se (?:encontr|hall)[^<]{0,60})', lc2)[:2])

st, final, lc3 = show("LC serie 2 temporadas", "https://www.lacartoons.com/serie/2")
log("  temporadas:", re.findall(r"Temporada\s*\d+", lc3)[:8])
ts = sorted(set(re.findall(r"capitulo/\d+\?t=(\d+)", lc3)))
log("  t params:", ts[:8])
per = {}
for t in ts:
    per[t] = len(set(re.findall(r"capitulo/(\d+)\?t=%s\b" % t, lc3)))
log("  eps por temporada:", per)

# ficha con sinopsis y metadatos
for pat in ("informacion-serie", "sinopsis", "descripcion", "marcador"):
    for x in [lc3[max(0, m.start() - 100):m.start() + 400].replace("\n", " ") for m in re.finditer(pat, lc3, re.I)][:1]:
        log("  [%s] %s" % (pat, x[:480]))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:150000])
