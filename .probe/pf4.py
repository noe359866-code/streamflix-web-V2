import re, json, urllib.request, gzip, ssl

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


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,application/xhtml+xml,*/*;q=0.8"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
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


def head(url, ref=""):
    headers = {"User-Agent": UA, "Accept": "*/*"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with OPENER.open(r, timeout=30) as res:
            return res.status, "", res.headers.get("Location", "")
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("Location", ""), (e.read()[:120].decode("utf-8", "replace") if e.fp else "")
    except Exception as e:
        return 0, "", "ERR " + str(e)[:120]


def brief(txt, n=400):
    return (txt or "").replace("\n", " ")[:n]


# ------------------------------------------------------------------ PELISJUANITA
log("################# PELISJUANITA")
base = "https://pelisjuanita.org"
st, f, ct, b = get(base + "/api/rest/v1/content/movie/spider-man-un-nuevo-dia-2026", base + "/", "application/json")
log("content -> %s (%s chars)" % (st, len(b)))
try:
    j = json.loads(b)
    log("claves:", sorted(j.keys()))
    for k in ("item", "movie", "data", "media"):
        if isinstance(j.get(k), dict):
            log("  %s claves: %s" % (k, sorted(j[k].keys())))
    for k in sorted(j.keys()):
        v = j[k]
        if isinstance(v, str) and len(v) < 200:
            log("   %-22s %s" % (k, v))
        elif isinstance(v, (dict, list)):
            s = json.dumps(v, ensure_ascii=False)
            if re.search(r"player|server|embed|videoapp|\.m3u8|http", s, re.I):
                log("   %-22s %s" % (k, s[:700]))
except Exception as e:
    log(" no json:", brief(b, 300), e)

# el player declarado en meta
st, f, ct, page = get(base + "/pelicula/spider-man-un-nuevo-dia-2026", base + "/")
log("\ntwitter:player:", re.findall(r'twitter:player" content="([^"]+)"', page)[:3])
log("siteConfig:", brief(re.search(r"window\.siteConfig=(\{.*?\});", page, re.S).group(1) if re.search(r"window\.siteConfig=(\{.*?\});", page, re.S) else "", 500))

for u in ["https://videoapp.mov/e/movie/969681", "https://videoapp.mov/e/series/969681"]:
    st, f, ct, pl = get(u, base + "/")
    log("\n%s -> %s (%s chars, %s)" % (u, st, len(pl), ct[:30]))
    log("  body:", brief(pl, 500))
    log("  iframes:", re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", pl)[:4])
    log("  urls:", sorted(set(re.findall(r"https?://[^\"'\s<>]{10,120}", pl)))[:6])

# ------------------------------------------------------------------ CINEHDPLUS
log("\n################# CINEHDPLUS goto")
page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, ct, page = get(page_url, "https://cinehdplus.org/")
tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"[^>]*data-lang="([^"]*)"', page)
log("tabs:", [(d, l) for _, d, l in tabs])
for u, domain, lang in tabs[:5]:
    st1, f1, ct1, pl = get("https:" + u, page_url)
    goto = re.findall(r'src="(goto\.php\?h=[^"]+)"', pl) or re.findall(r'href="(goto\.php\?h=[^"]+)"', pl)
    if not goto:
        log("  %-12s sin goto" % domain)
        continue
    g = goto[0].replace("&amp;", "&")
    st2, loc, extra = head("https://api.cinehdplus.org/ir/" + g, page_url)
    log("  %-12s goto -> %s loc=%s %s" % (domain, st2, loc[:120], extra[:80]))
    if loc:
        st3, f3, ct3, dest = get(loc, page_url)
        log("     dest %s -> %s (%s chars)" % (loc[:80], st3, len(dest)))
        log("     iframes:", re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", dest)[:3])
        log("     m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", dest)))[:3])

# ------------------------------------------------------------------ PELISFORTE
log("\n################# PELISFORTE mp4.nu")
pf = "https://www2.pelisforte.se"
st, f, ct, page = get(pf + "/pelicula/amos-del-universo-2026-1782087198", pf + "/portal003")
ifr = list(dict.fromkeys(re.findall(r'<iframe[^>]*\bsrc="([^"]+)"', page)))
log("iframes únicos: %d" % len(ifr))
u = ifr[0]
st, f, ct, pl = get(u, pf + "/")
log("mp4.nu -> %s (%s chars)" % (st, len(pl)))
log("BODY COMPLETO:\n" + pl[:2600])
log("\nm3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", pl)))[:3])

# ------------------------------------------------------------------ LAMOVIE
log("\n################# LAMOVIE")
base = "https://lamovie.org"
for u in ["/peliculas/", "/series/"]:
    st, f, ct, b = get(base + u, base + "/")
    hrefs = sorted(set(re.findall(r'href="([^"]+)"', b)))
    cand = [x for x in hrefs if not re.search(r"wp-|genero|page|feed|#|\.(css|js|png|jpg|ico|xml)", x)]
    log("\n%s -> %s (%s hrefs)" % (u, st, len(hrefs)))
    log("  candidatos:", cand[:20])
st, f, ct, b = get(base + "/wp-json/wpf/v1", base + "/", "application/json")
try:
    j = json.loads(b)
    log("\nwpf/v1 rutas:", list((j.get("routes") or {}).keys())[:25])
except Exception:
    log("\nwpf/v1:", brief(b, 200))
st, f, ct, b = get(base + "/wp-json/spc/v1", base + "/", "application/json")
try:
    j = json.loads(b)
    log("spc/v1 rutas:", list((j.get("routes") or {}).keys())[:25])
except Exception:
    log("spc/v1:", brief(b, 200))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
