import re, json, urllib.request, urllib.parse, gzip, ssl, traceback

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
T = 12


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OP = urllib.request.build_opener(NoRedirect)


def log(*a):
    OUT.append(" ".join(str(x) for x in a))
    try:
        open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
    except Exception:
        pass


def req(url, ref="", accept="text/html,*/*;q=0.8", data=None, ctype=None, follow=True):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    body = data.encode() if isinstance(data, str) else data
    r = urllib.request.Request(url, headers=headers, data=body)
    op = urllib.request.build_opener() if follow else OP
    try:
        with op.open(r, timeout=T) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), res.headers.get("Location", ""), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            b = e.read().decode("utf-8", "replace")
        except Exception:
            b = ""
        return e.code, url, (e.headers.get("Location", "") if e.headers else ""), b
    except Exception as e:
        return 0, url, "", "ERR " + str(e)[:120]


def brief(t, n=500):
    return (t or "").replace("\n", " ")[:n]


# ---------------------------------------------------------------- CINEHDPLUS cola
try:
    log("################# CINEHDPLUS go_ddh cola")
    page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
    st, f, _, page = req(page_url, "https://cinehdplus.org/")
    u, domain = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)[0]
    st1, f1, _, pl = req("https:" + u, page_url)
    g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)[0].replace("&amp;", "&")
    gurl = "https://api.cinehdplus.org/ir/" + g
    st2, _, _, gb = req(gurl, "https:" + u, follow=False)
    action, val = re.search(r'<form action="([^"]+)"[^>]*>.*?name="url" value="([^"]+)"', gb, re.S).groups()
    st3, _, loc, _ = req("https://api.cinehdplus.org/ir/" + action, gurl, data="url=" + urllib.parse.quote(val),
                         ctype="application/x-www-form-urlencoded", follow=False)
    nxt = urllib.parse.urljoin("https://api.cinehdplus.org/ir/", loc or "")
    st4, _, _, dd = req(nxt, "https://api.cinehdplus.org/ir/" + action)
    log("go_ddh -> %s (%s chars)" % (st4, len(dd)))
    log("TAIL:\n" + dd[-2400:])
    log("form:", re.findall(r'<form[^>]*>', dd)[:3])
    log("inputs:", re.findall(r'<input[^>]*value="([^"]{20,})"', dd)[:3])
    log("urls:", sorted(set(re.findall(r"https?://[^\"'\s<>\\)]{14,140}", dd)))[:8])
except Exception:
    log("CH ERROR:", traceback.format_exc()[:500])

# ---------------------------------------------------------------- LAMOVIE api
try:
    log("\n################# LAMOVIE api app.js")
    base = "https://lamovie.org"
    st, _, _, js = req(base + "/wp-content/themes/lamovie/assets/build/static/assets/app.js?v=1787967824",
                       base + "/", "text/javascript,*/*")
    log("app.js %s chars" % len(js))
    for m in list(re.finditer(r"apiUrl", js))[:8]:
        log("  ...", js[max(0, m.start() - 260):m.start() + 260].replace("\n", " "))
    for kw in ["/embed/", "player:", "player=", "post_id", "postId", "_id", "season", "episode", "iframe"]:
        ctx = [js[max(0, m.start() - 160):m.start() + 220].replace("\n", " ") for m in list(re.finditer(re.escape(kw), js))[:2]]
        if ctx:
            log("\n  [%s] %s" % (kw, " || ".join(ctx)[:600]))
    st2, _, _, page = req(base + "/series/visionquest-2026/", base + "/")
    log("\n  ficha ids:", re.findall(r'(?:data-[\w-]*id|post_id|"id")[:=]\s*"?(\d{3,9})', page)[:6])
    for sid in re.findall(r"data-key=\"([^\"]+)\"", page)[:1]:
        log("  data-key:", sid)
except Exception:
    log("LM ERROR:", traceback.format_exc()[:600])

# ---------------------------------------------------------------- resumen
log("\n################# FIN")
