import re, json, urllib.request, urllib.parse, urllib.error, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
T = 12


def log(*a):
    OUT.append(" ".join(str(x) for x in a))
    try:
        open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
    except Exception:
        pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def raw(url, ref="", data=None, ctype=None, follow=True):
    headers = {"User-Agent": UA, "Accept": "*/*", "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    body = data.encode() if isinstance(data, str) else data
    r = urllib.request.Request(url, headers=headers, data=body)
    op = urllib.request.build_opener() if follow else OPENER
    try:
        with op.open(r, timeout=T) as res:
            b = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                b = gzip.decompress(b)
            return res.status, res.geturl(), res.headers.get("Location") or "", b.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            b = e.read().decode("utf-8", "replace")
        except Exception:
            b = ""
        return e.code, url, e.headers.get("Location") or "", b
    except Exception as e:
        return 0, url, "", "ERR " + str(e)[:120]


def brief(t, n=280):
    return (t or "").replace("\n", " ")[:n]


# ---------------------------------------------------------------- pelisforte
log("== pelisforte: los 4 hashes ==")
PF = "https://www2.pelisforte.se"
st, u, loc, b = raw(PF + "/?s=animales", PF + "/")
links = re.findall(r'href="(https?://[^"]*?/pelicula/[^"]+)"', b)
if links:
    st, u, loc, b = raw(links[0], PF + "/")
    hashes = list(dict.fromkeys(re.findall(r"mp4\.nu/\?h=([A-Za-z0-9+/=_-]+)", b)))
    log(" hashes:", len(hashes))
    for i, h in enumerate(hashes):
        st, u, loc, body = raw("https://mp4.nu/r.php?h=" + urllib.parse.quote(h), "https://mp4.nu/", follow=False)
        log("  [%d] r.php -> %s %s" % (i, st, loc[:150]))
        if loc:
            try:
                st2, u2, loc2, body2 = raw(loc, "https://mp4.nu/", follow=False)
                log("      destino -> %s len=%d %s" % (st2, len(body2), brief(body2, 200)))
                if re.search(r"\.m3u8", body2):
                    log("      M3U8:", re.findall(r"https?://[^\"'\s]+\.m3u8[^\"'\s]*", body2)[:2])
            except Exception as e:
                log("      destino ERR", e)
    # página del player mp4.nu
    st, u, loc, body = raw("https://mp4.nu/?h=" + urllib.parse.quote(hashes[0]), links[0])
    log(" mp4.nu player len=%d" % len(body))
    log("  ", brief(body, 1800))

# ------------------------------------------------------------------- lamovie
log("")
log("== lamovie rutas ==")
LM = "https://lamovie.org"
st, u, loc, b = raw(LM + "/", LM + "/")
app = re.findall(r'src="([^"]*app[^"]*\.js[^"]*)"', b)
log(" app.js:", app[:2])
for cand in ("/movies/animales-2026", "/movie/animales-2026", "/pelicula/animales-2026",
             "/peliculas/animales-2026", "/movies/animales-2026/"):
    st, u, loc, body = raw(LM + cand, LM + "/")
    log("  %-28s -> %s len=%d title=%s" % (cand, st, len(body),
        brief(re.search(r"<title>([^<]*)</title>", body).group(1) if re.search(r"<title>([^<]*)</title>", body) else "", 60)))
if app:
    js = app[0] if app[0].startswith("http") else LM + ("" if app[0].startswith("/") else "/") + app[0]
    st, u, loc, jsb = raw(js, LM + "/")
    log(" bundle ->", st, "len", len(jsb))
    for pat in (r"/wp-api/v1/player[^\"'`]{0,120}", r"[\"'`]/movies/[\"'`+:]", r"[\"'`]movies[\"'`]",
                r"player\?[^\"'`]{0,80}", r"_id[^\"'`]{0,40}"):
        hits = list(dict.fromkeys(re.findall(pat, jsb)))[:4]
        for h in hits:
            log("   js:", brief(h, 150))
    idx = jsb.find("/wp-api/v1/player")
    if idx > 0:
        log("  ctx player:", brief(jsb[max(0, idx - 300):idx + 300], 700))

# --------------------------------------------------------------- cinehdplus
log("")
log("== cinehdplus ficha ==")
CH = "https://cinehdplus.org"
API = "https://api.cinehdplus.org/ir/"
st, u, loc, b = raw(CH + "/?s=animales", CH + "/")
fic = list(dict.fromkeys(re.findall(r'href="(https?://[^"]*?/(?:pelicula|serie)-\d+/[^"]+)"', b)))
log(" fichas:", len(fic), fic[:1])
if fic:
    st, u, loc, b = raw(fic[0], CH + "/")
    tabs = re.findall(r'<button[^>]*data-url="([^"]+)"[^>]*>', b)
    log(" ficha ->", st, "len", len(b), "tabs:", len(tabs))
    for t in tabs[:5]:
        log("  tab:", brief(t, 220))
    if tabs:
        top = tabs[0].replace("&amp;", "&")
        if top.startswith("//"):
            top = "https:" + top
        st, u, loc, body = raw(top, CH + "/", follow=False)
        log(" player.php ->", st, "len", len(body))
        log("  ", brief(body, 700))
        g = re.findall(r'(?:src|href)="([^"]*goto\.php\?h=[^"]+)"', body)
        log("  goto refs:", len(g))
        if g:
            url = API + g[0].replace("&amp;", "&")
            st, u, loc, body = raw(url, top, follow=False)
            f = re.search(r'<form[^>]*action="([^"]+)"[^>]*>', body)
            v = re.search(r'name="url"\s+value="([^"]+)"', body)
            log(" goto ->", st, "loc", loc[:80], "form", bool(f), "url?", bool(v))
            if f and v:
                st, u, loc, body = raw(API + f.group(1), url,
                                       data=urllib.parse.urlencode({"url": v.group(1)}),
                                       ctype="application/x-www-form-urlencoded", follow=False)
                log(" rd ->", st, "loc", loc[:140])
                if loc:
                    page = loc if loc.startswith("http") else API + loc.lstrip("/")
                    st, u, l2, body = raw(page, url, follow=False)
                    f2 = re.search(r'<form[^>]*action="([^"]+)"[^>]*>', body)
                    v2 = re.search(r'name="url"\s+value="([^"]+)"', body)
                    log(" go_ddh ->", st, "len", len(body), "form2", bool(f2), "url?", bool(v2))
                    if f2 and v2:
                        st, u, l3, body = raw(API + f2.group(1), page,
                                              data=urllib.parse.urlencode({"url": v2.group(1), "dl": "0"}),
                                              ctype="application/x-www-form-urlencoded", follow=False)
                        log(" redir_ddh ->", st, "loc", l3[:220])
                        if l3:
                            st, u, l4, body = raw(l3, page, follow=True)
                            log(" FINAL ->", st, "len", len(body), brief(body, 260))
                            log("  m3u8?", bool(re.search(r"\.m3u8", body)),
                                re.findall(r"https?://[^\"'\s]+\.m3u8[^\"'\s]*", body)[:2])
                            for tag in re.findall(r"<iframe[^>]*>", body)[:2]:
                                log("  iframe:", brief(tag, 260))

# ------------------------------------------------------------- pelisjuanita
log("")
log("== pelisjuanita serie ==")
PJ = "https://pelisjuanita.org"
st, u, loc, b = raw(PJ + "/api/rest/v1/search?q=vision", PJ + "/")
log(" search ->", st, brief(b, 300))
try:
    j = json.loads(b)
    it = (j.get("items") or [{}])[0]
    log("  item:", brief(json.dumps({k: it.get(k) for k in ("slug", "kind", "title", "year", "catalog_item_id")}, ensure_ascii=False), 300))
    if it.get("kind") == "series":
        st, u, loc, b = raw(PJ + "/api/rest/v1/content/series/" + it["slug"], PJ + "/")
        try:
            c = json.loads(b)
            log("  content series claves:", sorted(c.keys()))
            log("  player_url:", brief(str(c.get("player_url")), 150))
        except Exception as e:
            log("  content ERR", e, brief(b, 120))
        st, u, loc, b = raw(PJ + "/api/rest/v1/episodes?item_id=%s&season=1&limit=3&page=1" % it.get("catalog_item_id"), PJ + "/")
        log("  episodes ->", st, brief(b, 400))
except Exception as e:
    log(" ERR", e)

log("")
log("DONE")
print("\n".join(OUT)[:60000])
