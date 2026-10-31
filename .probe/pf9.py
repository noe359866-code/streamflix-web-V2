import re, json, urllib.request, urllib.parse, gzip, ssl, traceback

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
TIMEOUT = 12


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def flush():
    try:
        open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
    except Exception:
        pass


def log(*a):
    OUT.append(" ".join(str(x) for x in a))
    flush()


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
        with opener.open(r, timeout=TIMEOUT) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), res.headers.get("Location", ""), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            b = e.read().decode("utf-8", "replace")
        except Exception:
            b = ""
        return e.code, url, e.headers.get("Location", "") if e.headers else "", b
    except Exception as e:
        return 0, url, "", "ERR " + str(e)[:120]


def brief(t, n=400):
    return (t or "").replace("\n", " ")[:n]


flush()
try:
    log("################# CINEHDPLUS rd.php (POST)")
    page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
    st, f, _, page = req(page_url, "https://cinehdplus.org/")
    tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)
    log("tabs:", len(tabs))
    for u, domain in tabs[:2]:
        st1, f1, _, pl = req("https:" + u, page_url)
        g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)
        log("  %s player.php=%s goto=%s" % (domain, st1, bool(g)))
        if not g:
            continue
        gurl = "https://api.cinehdplus.org/ir/" + g[0].replace("&amp;", "&")
        st2, f2, _, gb = req(gurl, "https:" + u, follow=False)
        form = re.search(r'<form action="([^"]+)"[^>]*>.*?name="url" value="([^"]+)"', gb, re.S)
        log("  %s goto=%s form=%s" % (domain, st2, bool(form)))
        if not form:
            continue
        action, val = form.group(1), form.group(2)
        st3, f3, loc, rb = req("https://api.cinehdplus.org/ir/" + action, gurl,
                               data="url=" + urllib.parse.quote(val),
                               ctype="application/x-www-form-urlencoded", follow=False)
        log("  %s rd.php -> %s loc=%s body=%s" % (domain, st3, loc[:120], brief(rb, 120)))
        if loc:
            st4, f4, _, dest = req(loc, "https://api.cinehdplus.org/ir/" + action)
            log("     dest -> %s (%s chars) iframes=%s" % (st4, len(dest), re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", dest)[:2]))
            log("     m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", dest)))[:2])
except Exception:
    log("CH ERROR:", traceback.format_exc()[:600])

try:
    log("\n################# LAMOVIE")
    base = "https://lamovie.org"
    st, f, _, page = req(base + "/series/visionquest-2026/", base + "/")
    log("ficha -> %s (%s chars)" % (st, len(page)))
    scripts = re.findall(r'<script[^>]*src="([^"]+)"', page)
    log("scripts:", [s[:100] for s in scripts][:8])
    log("data-key:", re.findall(r'data-key="([^"]{0,120})"', page)[:2])
    log("data-cp:", re.findall(r'data-cp-[a-z]+="([^"]{0,100})"', page)[:4])
    inline = re.findall(r"<script[^>]*>(.{120,4000}?)</script>", page, re.S)
    for i, s in enumerate(inline[:5]):
        if re.search(r"player|api|video|embed|ajax|fetch|siteConfig", s, re.I):
            log("  [inline %d] %s" % (i, brief(s, 500)))
    for s in scripts[:3]:
        u = s if s.startswith("http") else base + s
        st2, _, _, js = req(u, base + "/", "text/javascript,*/*")
        log("  %s -> %s (%s chars)" % (u[-70:], st2, len(js)))
        log("    /api/:", sorted(set(re.findall(r"[\"'](/api/[^\"']{2,60})[\"']", js)))[:10])
        log("    keys:", sorted(set(re.findall(r"(player_url|playerUrl|servers|embed_url|\.m3u8|ajaxurl|post_id)", js)))[:8])
except Exception:
    log("LM ERROR:", traceback.format_exc()[:600])

try:
    log("\n################# LECTOR r.jina.ai")
    for u in ["https://pelisgo.online/movies/animales", "https://pelispedia.mov/"]:
        st, f, _, b = req("https://r.jina.ai/" + u, "", "text/plain,*/*")
        log("  %s -> %s (%s chars) %s" % (u, st, len(b), brief(b, 300)))
except Exception:
    log("JINA ERROR:", traceback.format_exc()[:600])

flush()
