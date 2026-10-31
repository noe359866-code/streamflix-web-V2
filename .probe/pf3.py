import re, json, urllib.request, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,application/xhtml+xml,*/*;q=0.8", data=None, ctype=None):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    r = urllib.request.Request(url, headers=headers, data=(data.encode() if isinstance(data, str) else data))
    try:
        with urllib.request.urlopen(r, timeout=40, context=CTX) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), res.headers.get("Content-Type", ""), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, url, "", body
    except Exception as e:
        return 0, url, "", "ERR " + str(e)[:140]


def brief(txt, n=260):
    return (txt or "").replace("\n", " ")[:n]


# ------------------------------------------------------------------ PELISJUANITA
log("################# PELISJUANITA (api rest)")
base = "https://pelisjuanita.org"
tests = [
    "/api/rest/v1/search?q=animales",
    "/api/rest/v1/search?query=animales",
    "/api/rest/v1/search?term=animales",
    "/api/rest/v1/search?q=animales&kind=movie",
    "/api/rest/v1/content/movie/spider-man-un-nuevo-dia-2026",
    "/api/rest/v1/item?id=1",
    "/api/rest/v1/listing?kind=movie&order=recent&page=1&limit=3",
]
for t in tests:
    st, f, ct, b = get(base + t, base + "/", "application/json,*/*")
    log("\n  %s -> %s (%s, %s)" % (t, st, ct[:30], len(b)))
    log("    ", brief(b, 500))

# ¿de dónde salen los servidores? busca en el bundle
st, f, ct, page = get(base + "/pelicula/spider-man-un-nuevo-dia-2026", base + "/")
for kw in ["player", "server", "embed", "servers", "videoapi", "sources"]:
    hits = [page[max(0, m.start() - 120):m.start() + 200].replace("\n", " ")
            for m in list(re.finditer(kw, page, re.I))[:2]]
    if hits:
        log("  [%s] %s" % (kw, " || ".join(hits)[:400]))
st, f, ct, js = get("https://videoapi.la/theme-assets/themes/popr/61968025cb2839b32ce3/bundle.legacy.js",
                    base + "/", "text/javascript,*/*")
log("\n  bundle %s (%s chars)" % (st, len(js)))
for kw in [r"/api/[a-z0-9/{}\-_?=&.]{3,60}", r"servers?", r"player_url", r"stream_url", r"embed"]:
    found = sorted(set(re.findall(kw, js)))[:12]
    log("   %s -> %s" % (kw, found))

# ------------------------------------------------------------------ CINEHDPLUS
log("\n################# CINEHDPLUS")
for q in ["/wp-json/api_v1/buscar?s=animales", "/wp-json/api_v1/buscar?query=animales",
          "/wp-json/api_v1/buscar?term=animales", "/wp-json/api_v1/buscar?q=animales&type=movie",
          "/wp-json/api_v1/buscar?search=animales"]:
    st, f, ct, b = get("https://cinehdplus.org" + q, "https://cinehdplus.org/", "application/json")
    log("  %-46s -> %s %s" % (q, st, brief(b, 220)))
st, f, ct, b = get("https://cinehdplus.org/wp-json/api_v1/buscar", "https://cinehdplus.org/",
                   "application/json", data=json.dumps({"q": "animales"}), ctype="application/json")
log("  POST json -> %s %s" % (st, brief(b, 260)))
st, f, ct, b = get("https://cinehdplus.org/wp-json/wp/v2/search?search=animales", "https://cinehdplus.org/", "application/json")
log("  wp/v2/search -> %s %s" % (st, brief(b, 400)))

page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, ct, page = get(page_url, "https://cinehdplus.org/")
h = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"', page)
log("\n  tabs: %d" % len(h))
if h:
    for u in h[:2]:
        st, f, ct, pl = get("https:" + u, page_url)
        log("\n  player.php[%s] -> %s (%s chars)" % (u[-24:], st, len(pl)))
        log("    body:", brief(pl, 900))
        log("    src/url:", sorted(set(re.findall(r'(?:src|href|url)\s*[=:]\s*["\']([^"\']{10,200})', pl)))[:6])

# ------------------------------------------------------------------ PELISFORTE
log("\n################# PELISFORTE (mp4.nu)")
pf = "https://www2.pelisforte.se"
st, f, ct, page = get(pf + "/pelicula/amos-del-universo-2026-1782087198", pf + "/portal003")
ifr = re.findall(r'<iframe[^>]*\bsrc="([^"]+)"', page)
log("  iframes únicos: %d" % len(set(ifr)))
for u in list(dict.fromkeys(ifr))[:2]:
    log("\n  iframe %s" % u[:110])
    st, f, ct, pl = get(u, pf + "/")
    log("   -> %s (%s chars, %s)" % (st, len(pl), ct[:30]))
    log("   body:", brief(pl, 800))
    log("   m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", pl)))[:3])
    log("   srcs:", sorted(set(re.findall(r'(?:src|href|url)\s*[=:]\s*["\']([^"\']{10,200})', pl)))[:6])
# buscador torofilm
for q in ["/?s=animales", "/?s=animales&post_type=movies"]:
    st, f, ct, b = get(pf + q, pf + "/portal003")
    log("\n  search %s -> %s (%s chars)" % (q, st, len(b)))
    log("   results:", re.findall(r'href="(https://www2\.pelisforte\.se/pelicula/[^"]+)"', b)[:5])

# ------------------------------------------------------------------ LAMOVIE
log("\n################# LAMOVIE")
base = "https://lamovie.org"
for u in ["/peliculas/", "/series/"]:
    st, f, ct, b = get(base + u, base + "/")
    log("  %-14s -> %s (%s chars)" % (u, st, len(b)))
    log("   fichas:", re.findall(r'href="(https://lamovie\.org/(?:pelicula|serie)[^"]*)"', b)[:5])
    log("   otros:", sorted(set(re.findall(r'href="(https://lamovie\.org/[a-z0-9-]+/[^"]{3,60})"', b)))[:5])
for ns in ["wpf/v1", "spc/v1", "wp/v2/movies", "wp/v2/series", "wp/v2/search?search=animales"]:
    st, f, ct, b = get("{}/wp-json/{}".format(base, ns), base + "/", "application/json")
    log("  rest %-32s -> %s %s" % (ns, st, brief(b, 220)))

# ------------------------------------------------------------------ PELISGO / PELISPEDIA
log("\n################# PELISGO / PELISPEDIA")
for u in ["https://pelisgo.online/", "https://pelispedia.mov/", "https://pelispedia.mov/pelicula/animales",
          "http://pelispedia.mov/"]:
    st, f, ct, b = get(u, "https://www.google.com/")
    log("  %-45s -> %s (%s chars) %s" % (u, st, len(b), brief(b, 120)))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
