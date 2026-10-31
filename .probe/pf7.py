import re, json, urllib.request, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
GOOGLE = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
MOBILE = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
          "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,application/xhtml+xml,*/*;q=0.8", ua=None):
    headers = {"User-Agent": ua or UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=40, context=CTX) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:
            body = ""
        return e.code, url, body
    except Exception as e:
        return 0, url, "ERR " + str(e)[:140]


def brief(t, n=500):
    return (t or "").replace("\n", " ")[:n]


# ------------------------------------------------------------------ CINEHDPLUS
log("################# CINEHDPLUS goto (cola)")
page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, page = get(page_url, "https://cinehdplus.org/")
tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)
for u, domain in tabs[:2]:
    st1, f1, pl = get("https:" + u, page_url)
    g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)
    if not g:
        continue
    gurl = "https://api.cinehdplus.org/ir/" + g[0].replace("&amp;", "&")
    st2, f2, gb = get(gurl, "https:" + u)
    tail = gb[-2600:]
    log("\n%s -> %s (%s chars) TAIL:\n%s" % (domain, st2, len(gb), tail))
    log("  urls:", sorted(set(re.findall(r"https?://[^\"'\s<>\\)]{12,140}", tail)))[:6])

# ------------------------------------------------------------------ OKHD
log("\n################# PELISFORTE okhd/bysedik")
st, f, b = get("https://okhd.nu/embed-4g76nvwnzw5w.html", "https://mp4.nu/")
log("okhd -> %s (%s chars)" % (st, len(b)))
log("  eval:", bool(re.search(r"eval\(function\(p,a,c,k,e", b)))
log("  scripts:", [x[:100] for x in re.findall(r'<script[^>]*src="([^"]+)"', b)][:8])
log("  packed/urls:", sorted(set(re.findall(r"https?://[^\"'\s\\]{20,140}", b)))[:6])
log("  tail:", brief(b[-1500:], 1500))

# ------------------------------------------------------------------ PELISJUANITA series
log("\n################# PELISJUANITA series")
base = "https://pelisjuanita.org"
for q in ["/api/rest/v1/search?q=anatomia&kind=series", "/api/rest/v1/search?q=visionquest",
          "/api/rest/v1/listing?kind=series&order=recent&page=1&limit=2"]:
    st, f, b = get(base + q, base + "/", "application/json")
    try:
        j = json.loads(b)
        items = j.get("items") or []
        log("  %-58s -> %s items=%d %s" % (q, st, len(items), [(i.get("kind"), i.get("slug")) for i in items][:3]))
    except Exception:
        log("  %-58s -> %s %s" % (q, st, brief(b, 160)))
st, f, b = get(base + "/api/rest/v1/content/series/anatomia-segun-grey-2005", base + "/", "application/json")
try:
    d = json.loads(b)
    it = d.get("item") or {}
    log("\n  serie content: %s claves=%s" % (st, list(d.keys())))
    log("   player_url=%s seasons=%s eps=%s id=%s" % (it.get("player_url"), it.get("number_of_seasons"), it.get("number_of_episodes"), it.get("catalog_item_id")))
    log("   episode_seasons:", brief(json.dumps(d.get("episode_seasons"))[:300], 300))
    log("   episodes:", brief(json.dumps(d.get("episodes"))[:600], 600))
    eid = it.get("catalog_item_id")
    st2, f2, b2 = get(base + "/api/rest/v1/episodes?item_id=%s&season=1&limit=3&page=1" % eid, base + "/", "application/json")
    log("   episodes api -> %s %s" % (st2, brief(b2, 700)))
except Exception as e:
    log("  err", e, brief(b, 300))

# ------------------------------------------------------------------ LAMOVIE
log("\n################# LAMOVIE (UAs)")
base = "https://lamovie.org"
for ua, name in [(UA, "chrome"), (GOOGLE, "googlebot"), (MOBILE, "mobile")]:
    st, f, body = get(base + "/", base + "/", ua=ua)
    links = sorted(set(re.findall(r'href="(https://lamovie\.org/[^"?#]{4,90})"', body)))
    log("\n  %-10s -> %s final=%s (%s chars) links=%d" % (name, st, f[:60], len(body), len(links)))
    log("     ", [l for l in links if not re.search(r"wp-|feed|page/|xmlrpc|opensearch", l)][:12])
for u in ["/series/visionquest-2026/", "/novelas/", "/pelicula/animales/"]:
    st, f, body = get(base + u, base + "/")
    log("\n  %-28s -> %s (%s chars) iframes=%s" % (u, st, len(body), re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", body)[:2]))
    log("     data-*:", sorted(set(re.findall(r'(data-[a-z0-9-]{3,18})=', body)))[:14])
    for kw in ["player", "server", "embed", "m3u8"]:
        h = [body[max(0, m.start() - 120):m.start() + 200].replace("\n", " ") for m in list(re.finditer(kw, body, re.I))[:1]]
        if h:
            log("     [%s] %s" % (kw, h[0][:320]))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
