import re, json, urllib.request, urllib.parse, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def flush():
    try:
        flush()
    except Exception:
        pass


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def req(url, ref="", accept="text/html,*/*;q=0.8", data=None, ctype=None, follow=True, ua=None):
    headers = {"User-Agent": ua or UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    body = data.encode() if isinstance(data, str) else data
    r = urllib.request.Request(url, headers=headers, data=body)
    opener = urllib.request.build_opener() if follow else OPENER
    try:
        with opener.open(r, timeout=45) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), res.headers.get("Location", ""), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            b = e.read().decode("utf-8", "replace")
        except Exception:
            b = ""
        return e.code, url, e.headers.get("Location", ""), b
    except Exception as e:
        return 0, url, "", "ERR " + str(e)[:140]


def brief(t, n=400):
    return (t or "").replace("\n", " ")[:n]


# ------------------------------------------------------------------ CINEHDPLUS rd.php
flush()
log("################# CINEHDPLUS rd.php (POST)")
page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, _, page = req(page_url, "https://cinehdplus.org/")
tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)
for u, domain in tabs[:5]:
    st1, f1, _, pl = req("https:" + u, page_url)
    g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)
    if not g:
        log("  %-12s sin goto" % domain)
        continue
    st2, f2, _, gb = req("https://api.cinehdplus.org/ir/" + g[0].replace("&amp;", "&"), "https:" + u, follow=False)
    form = re.search(r'<form action="([^"]+)"[^>]*>.*?name="url" value="([^"]+)"', gb, re.S)
    if not form:
        log("  %-12s sin form (%s)" % (domain, len(gb)))
        continue
    action, val = form.group(1), form.group(2)
    base = "https://api.cinehdplus.org/ir/"
    st3, f3, loc, rb = req(base + action, "https://api.cinehdplus.org/ir/" + g[0].replace("&amp;", "&"),
                           data="url=" + urllib.parse.quote(val), ctype="application/x-www-form-urlencoded", follow=False)
    log("  %-12s rd.php -> %s loc=%s" % (domain, st3, loc[:130]))
    if loc:
        st4, f4, _, dest = req(loc, base + action)
        log("     dest -> %s (%s chars) iframes=%s m3u8=%s" % (
            st4, len(dest), re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", dest)[:2],
            sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", dest)))[:2]))
    else:
        log("     body:", brief(rb, 300))

flush()
# ------------------------------------------------------------------ LAMOVIE
log("\n################# LAMOVIE scripts")
base = "https://lamovie.org"
st, f, _, page = req(base + "/series/visionquest-2026/", base + "/")
log("ficha -> %s (%s chars)" % (st, len(page)))
scripts = re.findall(r'<script[^>]*src="([^"]+)"', page)
log("scripts:", [s[:110] for s in scripts][:12])
inline = re.findall(r"<script[^>]*>(.{200,6000}?)</script>", page, re.S)
log("inline scripts: %d" % len(inline))
for i, s in enumerate(inline[:6]):
    if re.search(r"player|api|video|embed|ajax|fetch", s, re.I):
        log("  [inline %d] %s" % (i, brief(s, 700)))
log("  data-key:", re.findall(r'data-key="([^"]{0,120})"', page)[:3])
log("  data-cp:", re.findall(r'data-cp-[a-z]+="([^"]{0,120})"', page)[:4])
for s in scripts[:6]:
    u = s if s.startswith("http") else base + s
    st2, _, _, js = req(u, base + "/", "text/javascript,*/*")
    log("\n  %s -> %s (%s chars)" % (u[-60:], st2, len(js)))
    for kw in [r"/api/[a-z0-9/_\-]{3,50}", r"player_url", r"\.m3u8", r"embed", r"post_id|postId", r"ajax"]:
        h = sorted(set(re.findall(kw, js)))[:8]
        if h:
            log("     %s -> %s" % (kw, h))

flush()
# ------------------------------------------------------------------ LECTOR (pelisgo / pelispedia)
log("\n################# LECTOR r.jina.ai")
for u in ["https://pelisgo.online/movies/animales", "https://pelispedia.mov/"]:
    st, f, _, b = req("https://r.jina.ai/" + u, "", "text/plain,*/*", ua=UA)
    log("\n  %s -> %s (%s chars)" % (u, st, len(b)))
    log("   ", brief(b, 700))

flush()
