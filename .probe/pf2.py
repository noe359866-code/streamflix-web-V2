import re, json, urllib.request, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,application/xhtml+xml,*/*;q=0.8", data=None):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers, data=data)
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


def snip(txt, kw, n=1, before=100, after=240):
    out = []
    for m in list(re.finditer(kw, txt, re.I))[:n]:
        out.append(txt[max(0, m.start() - before):m.start() + after].replace("\n", " "))
    return out


# ---------------------------------------------------------------- PELISFORTE
log("################## PELISFORTE")
base = "https://www2.pelisforte.se"
st, final, ct, home = get(base + "/portal003")
fichas = sorted(set(re.findall(r'href="(https://www2\.pelisforte\.se/(?:pelicula|serie)/[^"]+)"', home)))
log("fichas:", fichas[:3])
for q in ["/?s=animales", "/?s=animales&post_type=movies", "/peliculas/?s=animales",
          "/search/animales", "/?post_type=movies&s=animales"]:
    st2, f2, c2, b2 = get(base + q, base + "/portal003")
    log("  search %-30s -> %s (%s chars) hits=%d" % (q, st2, len(b2), len(re.findall(r"(?i)animal", b2))))
if fichas:
    st3, f3, c3, page = get(fichas[0], base + "/portal003")
    log("\n  ficha %s -> %s (%s chars)" % (fichas[0][:90], st3, len(page)))
    log("  iframes:", re.findall(r"<iframe[^>]*\bsrc\s*=\s*[\"']([^\"']+)", page)[:6])
    log("  data-*:", sorted(set(re.findall(r'(data-[a-z0-9-]{3,20})=', page)))[:25])
    for kw in ["reproductor", "player", "server", "opci", "embed", "m3u8", "\.mp4", "torofilm"]:
        s = snip(page, kw, 2)
        if s:
            log("  [%s] %s" % (kw, " || ".join(s)[:420]))
    log("  scripts:", [x[:100] for x in re.findall(r'<script[^>]*src="([^"]+)"', page)][:12])

# ---------------------------------------------------------------- CINEHDPLUS
log("\n################## CINEHDPLUS")
st, f, ct, body = get("https://cinehdplus.org/wp-json/api_v1", "https://cinehdplus.org/", "application/json")
log("api_v1:", body[:400])
st, f, ct, body = get("https://cinehdplus.org/wp-json/api_v1/buscar?q=animales", "https://cinehdplus.org/", "application/json")
log("\nbuscar q=animales -> %s\n%s" % (st, body[:700]))

page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, ct, page = get(page_url, "https://cinehdplus.org/")
log("\nficha -> %s (%s chars)" % (st, len(page)))
tabs = re.findall(r"<[^>]*data-type=\"server\"[^>]*>", page)
log("tabs server (%d):" % len(tabs))
for t in tabs[:4]:
    log("   ", t[:400])
h = re.findall(r'player\.php\?h=([A-Za-z0-9+/=]+)', page)
log("hashes:", [x[:40] for x in h][:3])
if h:
    st, f, ct, pl = get("https://api.cinehdplus.org/ir/player.php?h=" + h[0], page_url)
    log("\nplayer.php -> %s (%s chars, %s)\n%s" % (st, len(pl), ct, pl[:700]))
    ifr = re.findall(r"<iframe[^>]*\bsrc\s*=\s*[\"']([^\"']+)", pl)
    log("  iframes del player:", ifr[:5])
    log("  urls:", sorted(set(re.findall(r'https?://[^"\'\\\s<>]+', pl)))[:8])

# ---------------------------------------------------------------- PELISJUANITA
log("\n################## PELISJUANITA")
base = "https://pelisjuanita.org"
for q in ["/buscar?q=animales", "/search?q=animales", "/peliculas"]:
    st, f, ct, b = get(base + q, base + "/")
    log("  %-24s -> %s (%s chars)" % (q, st, len(b)))
    if st == 200 and len(b) > 1000:
        log("     next/script:", bool(re.search(r"/_next/|src=\"[^\"]*\.js", b)))
        log("     api:", sorted(set(re.findall(r"[\"'](/?api/[^\"']{2,70})[\"']", b)))[:10])
        log("     links:", sorted(set(re.findall(r'href="(/[a-z]+/[^"]{3,60})"', b)))[:8])
st, f, ct, page = get(base + "/pelicula/spider-man-un-nuevo-dia-2026", base + "/")
log("\n  ficha -> %s (%s chars)" % (st, len(page)))
log("  body:", page[:900].replace("\n", " "))
log("  scripts:", [x[:110] for x in re.findall(r'<script[^>]*src="([^"]+)"', page)][:12])
log("  api:", sorted(set(re.findall(r"[\"'](/?api/[^\"']{2,70})[\"']", page)))[:15])
log("  next data:", bool(re.search(r"__NEXT_DATA__|/_next/", page)))

# ---------------------------------------------------------------- LAMOVIE
log("\n################## LAMOVIE")
base = "https://lamovie.org"
st, f, ct, home = get(base + "/")
log("  home %s (%s chars)" % (st, len(home)))
log("  body class:", (re.search(r"<body[^>]*>", home) or [""])[0][:200])
links = sorted(set(re.findall(r'href="(https://lamovie\.org/[a-z0-9-]+/[^"]{3,80})"', home)))
log("  links:", links[:10])
for q in ["/?s=animales", "/?s=animales&post_type=movies", "/peliculas/?s=animales"]:
    st2, f2, c2, b2 = get(base + q, base + "/")
    log("  search %-28s -> %s (%s chars)" % (q, st2, len(b2)))
for ns in ["wpf/v1", "spc/v1"]:
    st3, f3, c3, b3 = get("{}/wp-json/{}".format(base, ns), base + "/", "application/json")
    log("  rest %s -> %s %s" % (ns, st3, b3[:300]))
st4, f4, c4, b4 = get(base + "/wp-json/", base + "/", "application/json")
try:
    j = json.loads(b4)
    log("  rutas:", [r for r in j.get("routes", {}) if re.search(r"movie|serie|film|player|search|pelicula", r)][:30])
except Exception as e:
    log("  rest raiz:", b4[:200])

# ---------------------------------------------------------------- PELISGO / PELISPEDIA
log("\n################## PELISGO / PELISPEDIA (sin Cloudflare)")
for u in ["https://pelisgo.online/api/movies/animales", "https://pelisgo.online/movies/animales"]:
    st, f, ct, b = get(u, "https://pelisgo.online/")
    log("  %-45s -> %s (%s chars)" % (u, st, len(b)))
    log("     ", b[:160].replace("\n", " "))
for u in ["https://pelispedia.mov/", "https://pelispedia.mov/pelicula/animales", "https://www.pelispedia.mov/"]:
    st, f, ct, b = get(u, "")
    log("  %-45s -> %s (%s chars) %s" % (u, st, len(b), b[:100].replace("\n", " ")))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
