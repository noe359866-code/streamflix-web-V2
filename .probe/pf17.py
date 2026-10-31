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


def raw(url, ref="", data=None, ctype=None, follow=True, extra=None):
    headers = {"User-Agent": UA, "Accept": "*/*", "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    if extra:
        headers.update(extra)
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


def imgs(b):
    return list(dict.fromkeys(re.findall(r'<iframe[^>]*src="([^"]+)"', b)))[:3]


# ---------------------------------------------------------------- cinehdplus
log("== cinehdplus: cuarto salto ==")
CH = "https://cinehdplus.org"
API = "https://api.cinehdplus.org/ir/"
st, u, loc, b = raw(CH + "/?s=animales", CH + "/")
fic = list(dict.fromkeys(re.findall(r'href="(https?://[^"]*?/pelicula-\d+/[^"]+)"', b)))
if fic:
    st, u, loc, b = raw(fic[0], CH + "/")
    tabs = re.findall(r'<button[^>]*data-url="([^"]+)"[^>]*>', b)
    log(" tabs:", len(tabs))
    if tabs:
        top = tabs[0].replace("&amp;", "&")
        if top.startswith("//"):
            top = "https:" + top
        st, u, loc, body = raw(top, CH + "/", follow=False)
        g = re.findall(r'(?:src|href)="([^"]*goto\.php\?h=[^"]+)"', body)
        url = API + g[0].replace("&amp;", "&")
        st, u, loc, body = raw(url, top, follow=False)
        f = re.search(r'<form[^>]*action="([^"]+)"[^>]*>', body)
        v = re.search(r'name="url"\s+value="([^"]+)"', body)
        st, u, loc, body = raw(API + f.group(1), url,
                               data=urllib.parse.urlencode({"url": v.group(1)}),
                               ctype="application/x-www-form-urlencoded", follow=False)
        page = loc if loc.startswith("http") else API + loc.lstrip("/")
        log(" go_ddh page:", page[:120])
        st, u, l2, body = raw(page, url, follow=False)
        f2 = re.search(r'<form[^>]*action="([^"]+)"[^>]*>', body)
        v2 = re.search(r'name="url"\s+value="([^"]+)"', body)
        log(" go_ddh ->", st, "len", len(body), "form", f2.group(1) if f2 else None)
        if f2 and v2:
            st, u, l3, body = raw(API + f2.group(1), page,
                                  data=urllib.parse.urlencode({"url": v2.group(1), "dl": "0"}),
                                  ctype="application/x-www-form-urlencoded", follow=False)
            log(" redir_ddh ->", st, "loc", l3[:200], "len", len(body))
            log("  BODY:", brief(body, 2500))
            log("  iframes:", imgs(body))
            for w in re.findall(r"(?:window\.|document\.)?location(?:\.href|\.replace)?\s*[=(]\s*[\"']([^\"']{10,300})", body)[:3]:
                log("  js:", w[:200])
            for m in re.findall(r'name="(\w+)"\s+value="([^"]*)"', body)[:6]:
                log("  field:", m[0], "=", m[1][:80])

# ------------------------------------------------------------------- lamovie
log("")
log("== lamovie ficha ==")
LM = "https://lamovie.org"
for path in ("/peliculas/animales-2026", "/series/visionquest-2026"):
    st, u, loc, b = raw(LM + path, LM + "/")
    log(" %-28s -> %s len=%d" % (path, st, len(b)))
    log("   iframes:", imgs(b))
    for pat in (r'data-src="([^"]{0,240})"', r'data-embed="([^"]{0,240})"', r'data-key="([^"]{0,120})"'):
        for h in list(dict.fromkeys(re.findall(pat, b)))[:3]:
            log("   ", pat.split("=")[0], brief(h, 200))
    for m in re.finditer(r"(vimeos|goodstream|streamtape|filemoon)", b):
        s = max(0, m.start() - 150)
        log("   ctx:", brief(b[s:m.start() + 200], 380))
    ids = re.findall(r'data-(?:id|postid|key)="(\d{3,9})"', b)
    log("   ids:", list(dict.fromkeys(ids))[:4])

# ------------------------------------------------------------------ byse test
log("")
log("== byse (pelisforte) ==")
BY = "https://byseraguci.com"
st, u, loc, b = raw("https://mp4.nu/r.php?h=" + urllib.parse.quote("x"), "https://mp4.nu/", follow=False)
st, u, loc, body = raw(BY + "/e/tse927kxyjui/AFSDUM-18LA_2.mp4", "https://mp4.nu/")
log(" page ->", st, "len", len(body), brief(body, 700))
for ep in ("/api/videos/tse927kxyjui/", "/api/videos/tse927kxyjui/embed/details"):
    st, u, loc, body = raw(BY + ep, BY + "/e/tse927kxyjui/AFSDUM-18LA_2.mp4",
                           extra={"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"})
    log(" %-45s -> %s %s" % (ep, st, brief(body, 300)))

# -------------------------------------------------------------- pelisjuanita
log("")
log("== pelisjuanita serie ==")
PJ = "https://pelisjuanita.org"
st, u, loc, b = raw(PJ + "/api/rest/v1/content/series/wandavision-2021", PJ + "/")
log(" content ->", st, "len", len(b))
try:
    j = json.loads(b)
    item = j.get("item") or j
    log("  claves:", sorted(j.keys())[:12])
    log("  item claves:", sorted(item.keys())[:24] if isinstance(item, dict) else type(item))
    if isinstance(item, dict):
        log("  player_url:", brief(str(item.get("player_url")), 200))
        log("  catalog_item_id:", item.get("catalog_item_id"), "seasons:", item.get("number_of_seasons"))
except Exception as e:
    log("  ERR", e, brief(b, 200))
st, u, loc, b = raw(PJ + "/api/rest/v1/episodes?item_id=5616&season=1&limit=2&page=1", PJ + "/")
log(" episodes ->", st, brief(b, 500))

log("")
log("DONE")
print("\n".join(OUT)[:60000])
