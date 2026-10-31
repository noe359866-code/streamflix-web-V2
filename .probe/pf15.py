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


def brief(t, n=300):
    return (t or "").replace("\n", " ")[:n]


def show(tag, st, url, loc, body, n=260):
    log("  %-22s -> %s loc=%s len=%d %s" % (tag, st, (loc or "")[:110], len(body or ""), brief(body, n)))


# ------------------------------------------------------------------ pelisforte
log("== pelisforte ==")
PF = "https://www2.pelisforte.se"
st, u, loc, b = raw(PF + "/?s=animales", PF + "/")
links = re.findall(r'href="(https?://[^"]*?/pelicula/[^"]+)"', b)
log("search ->", st, "fichas:", len(links))
if links:
    ficha = links[0]
    log(" ficha:", ficha[:120])
    st, u, loc, b = raw(ficha, PF + "/")
    log(" ficha ->", st, "len", len(b))
    for tag in re.findall(r"<iframe[^>]*>", b)[:4]:
        log("  iframe:", brief(tag, 400))
    for m in re.findall(r'data-(?:url|src)="([^"]{10,400})"', b)[:6]:
        log("  data-*:", brief(m, 260))
    mp4 = re.findall(r"https?://mp4\.nu/\?h=([A-Za-z0-9+/=_-]+)", b)
    log(" mp4.nu hashes:", len(mp4))
    if mp4:
        h = mp4[0]
        st, u, loc, body = raw("https://mp4.nu/?h=" + h, ficha, follow=False)
        show("mp4.nu", st, u, loc, body)
        st, u, loc, body = raw("https://mp4.nu/r.php?h=" + urllib.parse.quote(h), "https://mp4.nu/", follow=False)
        show("r.php", st, u, loc, body)
        if loc:
            st2, u2, loc2, body2 = raw(loc, "https://mp4.nu/", follow=False)
            show("r.php destino", st2, u2, loc2, body2, 360)
            if loc2:
                st3, u3, loc3, body3 = raw(loc2, "https://mp4.nu/", follow=True)
                show("destino 2", st3, u3, loc3, body3, 360)

# -------------------------------------------------------------------- lamovie
log("")
log("== lamovie ==")
LM = "https://lamovie.org"
st, u, loc, b = raw(LM + "/movies/animales-2026/", LM + "/")
log("ficha ->", st, "len", len(b))
for pat in (r'data-src="[^"]{0,300}"', r'data-embed="[^"]{0,300}"', r'data-player="[^"]{0,300}"',
            r'data-post="[^"]{0,300}"', r'"embed[^"]{0,80}"'):
    hits = re.findall(pat, b)[:3]
    for h in hits:
        log("  ", brief(h, 240))
for m in re.finditer(r"(vimeos|goodstream|voe|streamtape|filemoon)", b):
    s = max(0, m.start() - 120)
    log("  ctx:", brief(b[s:m.start() + 160], 300))
    break
st, u, loc, body = raw(LM + "/wp-api/v1/player?_id=91024&type=movies", LM + "/movies/animales-2026/", follow=True)
show("player+type", st, u, loc, body, 500)
st, u, loc, body = raw(LM + "/wp-api/v1/player?slug=animales-2026", LM + "/movies/animales-2026/", follow=True)
show("player+slug", st, u, loc, body, 400)
st, u, loc, body = raw(LM + "/wp-api/v1/single/movies?_id=91024", LM + "/", follow=True)
show("single/movies", st, u, loc, body, 300)

# ---------------------------------------------------------------- pelisjuanita
log("")
log("== pelisjuanita ==")
PJ = "https://pelisjuanita.org"
st, u, loc, b = raw(PJ + "/api/rest/v1/search?q=spider", PJ + "/", follow=True)
log("search(q) ->", st, "len", len(b), brief(b, 200))
try:
    j = json.loads(b)
    items = j.get("items") or (j.get("data") or {}).get("items") or []
    log("  claves:", sorted(j.keys()), "items:", len(items))
    if items:
        it = items[0]
        log("  item claves:", sorted(it.keys()))
        log("  item:", brief(json.dumps({k: it.get(k) for k in list(it.keys())[:14]}, ensure_ascii=False), 700))
        slug = it.get("slug")
        kind = it.get("kind") or "movie"
        st, u, loc, b = raw(PJ + "/api/rest/v1/content/%s/%s" % (kind, slug), PJ + "/", follow=True)
        log("  content ->", st, "len", len(b), brief(b, 500))
except Exception as e:
    log("  JSON ERR", e)
st, u, loc, b = raw(PJ + "/api/rest/v1/search?query=spider", PJ + "/", follow=True)
log("search(query) ->", st, len(b), brief(b, 160))

# ------------------------------------------------------------------ cinehdplus
log("")
log("== cinehdplus ==")
CH = "https://cinehdplus.org"
API = "https://api.cinehdplus.org/ir/"
st, u, loc, b = raw(CH + "/?s=animales", CH + "/")
h = re.findall(r'data-url="([^"]*player\.php\?h=[^"]+)"', b)
log("search ->", st, "tabs:", len(h))
if h:
    top = h[0].replace("&amp;", "&")
    if top.startswith("//"):
        top = "https:" + top
    st, u, loc, body = raw(top, CH + "/", follow=False)
    log(" player.php ->", st, "loc", loc[:100], "len", len(body))
    for w in re.findall(r"(?:window\.)?location(?:\.href)?\s*=\s*[\"']([^\"']+)", body)[:3]:
        log("  js loc:", brief(w, 200))
    for w in re.findall(r"atob\(([^)]{0,120})\)", body)[:2]:
        log("  atob:", brief(w, 200))
    g = re.findall(r'(?:src|href)="([^"]*goto\.php\?h=[^"]+)"', body)
    if g:
        url = API + g[0].replace("&amp;", "&")
        st, u, loc, body = raw(url, top, follow=False)
        log(" goto ->", st, "loc", loc[:100], "len", len(body))
        f = re.search(r'<form[^>]*action="([^"]+)"[^>]*>', body)
        v = re.search(r'name="url"\s+value="([^"]+)"', body)
        log("  form:", bool(f), f.group(1)[:80] if f else "", "url?", bool(v))
        if f and v:
            nextu = API + f.group(1)
            st, u, loc, body = raw(nextu, url, data=urllib.parse.urlencode({"url": v.group(1)}),
                                   ctype="application/x-www-form-urlencoded", follow=False)
            log(" rd ->", st, "loc", loc[:140])
            if loc:
                page = loc if loc.startswith("http") else API + loc.lstrip("/")
                st, u, loc2, body = raw(page, nextu, follow=False)
                log(" go_ddh ->", st, "loc", loc2[:60], "len", len(body))
                f2 = re.search(r'<form[^>]*action="([^"]+)"[^>]*>', body)
                v2 = re.search(r'name="url"\s+value="([^"]+)"', body)
                log("  form2:", bool(f2), f2.group(1)[:80] if f2 else "", "url?", bool(v2))
                if f2 and v2:
                    n2 = API + f2.group(1)
                    st, u, loc3, body = raw(n2, page, data=urllib.parse.urlencode({"url": v2.group(1), "dl": "0"}),
                                           ctype="application/x-www-form-urlencoded", follow=False)
                    log(" redir_ddh ->", st, "loc", loc3[:200])
                    if loc3:
                        st, u, loc4, body = raw(loc3, page, follow=True)
                        log(" FINAL ->", st, "len", len(body), brief(body, 300))
                        log("  m3u8?", bool(re.search(r"\.m3u8", body)))
                        for tag in re.findall(r"<iframe[^>]*>", body)[:2]:
                            log("  iframe:", brief(tag, 300))

log("")
log("DONE")
print("\n".join(OUT)[:60000])
