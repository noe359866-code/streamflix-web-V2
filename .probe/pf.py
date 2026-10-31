import re, json, urllib.request, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,application/xhtml+xml,*/*;q=0.8"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=35, context=CTX) as res:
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


SITES = [
    ("pf", "https://www2.pelisforte.se/portal003", r"/(pelicula|movie|ver|series?)/[a-z0-9-]{6,}"),
    ("pg", "https://pelisgo.online/", r"/(movies|series)/[a-z0-9-]{4,}"),
    ("pp", "https://pelispedia.mov/", r"/(pelicula|movies?|serie|series?)/[a-z0-9-]{4,}"),
    ("ch", "https://cinehdplus.org/", r"/(pelicula-\d+|serie-\d+)/[a-z0-9-]+/?"),
    ("pj", "https://pelisjuanita.org/", r"/(pelicula|serie)/[a-z0-9-]{4,}"),
    ("lm", "https://lamovie.org/", r"/(pelicula|serie|movies?|series?)/[a-z0-9-]{4,}"),
]

for key, base, pat in SITES:
    root = base if base.endswith("/") else base + "/"
    st, final, ct, html = get(root)
    log("\n########## %s %s -> %s (%s chars, %s)" % (key, base, st, len(html), ct))
    if st != 200:
        log("  ERR:", html[:200])
        continue
    log("  title:", (re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I) or ["", ""])[1].strip()[:100])
    log("  wp-json:", bool(re.search(r"wp-json|wp-content|wp-includes", html)))
    log("  nextjs:", bool(re.search(r"/_next/|__NEXT_DATA__", html)))
    # enlaces de fichas
    hrefs = sorted(set(m.group(0).rstrip('"\'') for m in re.finditer(r'href="([^"]*)"', html) for _ in [0]))
    cand = [h for h in hrefs if re.search(pat, h)]
    log("  fichas (%d): %s" % (len(cand), cand[:4]))
    # buscador
    for q in ["/?s=animales", "/search?q=animales", "/buscar?q=animales", "/?q=animales"]:
        st2, final2, ct2, body2 = get(root.strip("/") + q, root)
        hits = len(re.findall(r"(?i)animales", body2))
        log("  search %-18s -> %s %s (matches=%d)" % (q, st2, (ct2 or "")[:24], hits))
    # ficha
    if cand:
        target = cand[0] if cand[0].startswith("http") else root.rstrip("/") + "/" + cand[0].lstrip("/")
        st3, final3, ct3, page = get(target, root)
        log("\n  ---- ficha %s -> %s (%s chars)" % (target[:110], st3, len(page)))
        ifr = re.findall(r"<iframe[^>]*\bsrc\s*=\s*[\"']([^\"']+)", page)
        log("  iframes:", ifr[:6])
        emb = sorted(set(re.findall(r"https?://[^\"'\s<>()]*?(?:embed|player|stream|video|m3u8|\.mp4)[^\"'\s<>()]*", page)))
        log("  embeds:", [e[:110] for e in emb if "tmdb" not in e and "image" not in e][:10])
        log("  m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", page)))[:4])
        apis = sorted(set(re.findall(r"[\"'](/api/[^\"']{2,80})[\"']", page)))
        log("  /api/:", apis[:15])
        scripts = re.findall(r'<script[^>]*src="([^"]+)"', page)
        log("  scripts:", [s[:90] for s in scripts][:10])
        for kw in ["player", "server", "option", "reproduc", "data-id", "data-post", "data-embed"]:
            hits = [page[max(0, m.start() - 90):m.start() + 130].replace("\n", " ") for m in list(re.finditer(kw, page, re.I))[:2]]
            if hits:
                log("  [%s] %s" % (kw, " || ".join(hits)[:400]))

# REST de cinehdplus y lamovie
for base in ["https://cinehdplus.org", "https://lamovie.org"]:
    st, final, ct, body = get(base + "/wp-json/", base + "/", "application/json")
    log("\n########## REST %s -> %s" % (base, st))
    try:
        j = json.loads(body)
        log("  namespaces:", j.get("namespaces"))
        routes = [r for r in (j.get("routes") or {}) if re.search(r"/(rm|api|player|movie|serie|search)", r)]
        log("  rutas:", routes[:40])
    except Exception as e:
        log("  no json:", body[:200], e)

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
