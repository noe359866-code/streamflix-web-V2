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


def brief(t, n=400):
    return (t or "").replace("\n", " ")[:n]


# ---------------------------------------------------------------- CINEHDPLUS
try:
    log("################# CINEHDPLUS cadena completa")
    page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
    st, f, _, page = req(page_url, "https://cinehdplus.org/")
    tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)
    for u, domain in tabs[:3]:
        st1, f1, _, pl = req("https:" + u, page_url)
        g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)
        if not g:
            log("  %s sin goto" % domain)
            continue
        gurl = "https://api.cinehdplus.org/ir/" + g[0].replace("&amp;", "&")
        st2, _, _, gb = req(gurl, "https:" + u, follow=False)
        form = re.search(r'<form action="([^"]+)"[^>]*>.*?name="url" value="([^"]+)"', gb, re.S)
        if not form:
            log("  %s sin form" % domain)
            continue
        action, val = form.group(1), form.group(2)
        st3, _, loc, _ = req("https://api.cinehdplus.org/ir/" + action, gurl,
                             data="url=" + urllib.parse.quote(val),
                             ctype="application/x-www-form-urlencoded", follow=False)
        nxt = urllib.parse.urljoin("https://api.cinehdplus.org/ir/", loc or "")
        log("  %-10s rd.php=%s -> %s" % (domain, st3, nxt[:110]))
        if not nxt:
            continue
        st4, f4, loc2, b4 = req(nxt, "https://api.cinehdplus.org/ir/" + action, follow=False)
        log("     go_ddh=%s loc=%s" % (st4, (loc2 or "")[:110]))
        final = urllib.parse.urljoin(nxt, loc2) if loc2 else nxt
        st5, f5, _, dest = req(final, nxt)
        log("     destino=%s -> %s (%s chars)" % (final[:100], st5, len(dest)))
        log("     iframes:", re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", dest)[:2])
        log("     m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", dest)))[:2])
        log("     urls:", sorted(set(re.findall(r"https?://[^\"'\s<>\\)]{16,120}", dest)))[:5])
except Exception:
    log("CH ERROR:", traceback.format_exc()[:500])

# ---------------------------------------------------------------- LAMOVIE
try:
    log("\n################# LAMOVIE config + api")
    base = "https://lamovie.org"
    st, f, _, page = req(base + "/series/visionquest-2026/", base + "/")
    cfg = re.search(r"window\.siteConfig\s*=\s*\{(.{0,4000}?)\}\s*;?\s*</script>", page, re.S)
    log("siteConfig:", brief(cfg.group(1) if cfg else "(no)", 1200))
    for kw in [r"apiBase[^,;]{0,80}", r"apiUrl[^,;]{0,80}", r"rest_url[^,;]{0,80}", r"endpoints?[^,;]{0,120}",
               r"player[^,;]{0,100}", r"post_id[^,;]{0,60}", r"nonce[^,;]{0,60}"]:
        h = re.findall(kw, page, re.I)[:4]
        if h:
            log("  page %-16s %s" % (kw, h))
    st2, _, _, js = req(base + "/wp-content/themes/lamovie/assets/build/static/assets/app.js?v=1787967824",
                        base + "/", "text/javascript,*/*")
    log("app.js -> %s (%s chars)" % (st2, len(js)))
    for kw in [r"https?://[a-z0-9.-]*lamovie[a-z0-9./_\-]*", r"/wp-json/[a-z0-9/_\-.]+",
               r"wpf/v1/[a-z0-9/_\-]+", r"[\"'][^\"']{0,30}/api/[a-z0-9/_\-]{2,50}[\"']",
               r"player_url", r"playerUrl", r"servers", r"embed_url", r"source[s]?\"?\s*:"]:
        h = sorted(set(re.findall(kw, js)))[:10]
        if h:
            log("  js %-22s %s" % (kw, h))
    i = js.find(".m3u8")
    log("  contexto .m3u8:", brief(js[max(0, i - 400):i + 200], 600) if i > 0 else "-")
except Exception:
    log("LM ERROR:", traceback.format_exc()[:500])

# ---------------------------------------------------------------- PELISJUANITA serie
try:
    log("\n################# PELISJUANITA episodio")
    base = "https://pelisjuanita.org"
    pu = "https://videoapp.mov/e/tv/1416/1/1"
    st, f, _, pl = req(pu, base + "/")
    log("player page -> %s (%s chars)" % (st, len(pl)))
    emb = re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", pl)
    log("  iframe:", (emb[0][:110] if emb else "-"))
    if emb:
        st2, _, _, v = req(emb[0].replace("&amp;", "&"), pu)
        m = sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", v)))
        log("  vimeos -> %s (%s chars) m3u8=%s" % (st2, len(v), m[:1]))
        if m:
            st3, _, _, mb = req(m[0], emb[0])
            log("  master -> %s (%s chars)" % (st3, len(mb)))
except Exception:
    log("PJ ERROR:", traceback.format_exc()[:500])

# ---------------------------------------------------------------- PELISGO
try:
    log("\n################# PELISGO directo + subdominios")
    for u in ["https://pelisgo.online/", "https://pelisgo.online/api/", "https://api.pelisgo.online/",
              "https://pelisgo.online/movies/animales"]:
        st, f, _, b = req(u, "https://www.google.com/")
        log("  %-42s -> %s (%s chars) %s" % (u, st, len(b), brief(b, 100)))
except Exception:
    log("PG ERROR:", traceback.format_exc()[:300])
