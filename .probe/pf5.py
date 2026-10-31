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


# ------------------------------------------------------------------ PELISFORTE
log("################# PELISFORTE r.php")
pf = "https://www2.pelisforte.se"
st, f, page = get(pf + "/pelicula/amos-del-universo-2026-1782087198", pf + "/portal003")
ifr = list(dict.fromkeys(re.findall(r'<iframe[^>]*\bsrc="([^"]+)"', page)))
log("iframes: %d" % len(ifr))
for u in ifr[:2]:
    h = re.search(r"\?h=([^&]+)", u).group(1)
    r = "https://mp4.nu/r.php?h=" + h
    st, f, body = get(r, "https://mp4.nu/")
    log("\nr.php -> %s (%s chars) final=%s" % (st, len(body), f[:100]))
    log("  body:", brief(body, 700))
    log("  m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", body)))[:3])
    log("  redirects:", re.findall(r"(?:location(?:\.href|\.replace)\s*[=(]\s*[\"']?|window\.open\([\"'])([^\"')]{10,200})", body, re.I)[:4])
    log("  iframes:", re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", body)[:3])

# ------------------------------------------------------------------ VIMEOS
log("\n################# VIMEOS (PelisJuanita)")
base = "https://pelisjuanita.org"
st, f, j = get(base + "/api/rest/v1/content/movie/spider-man-un-nuevo-dia-2026", base + "/", "application/json")
player_url = ""
try:
    player_url = (json.loads(j).get("item") or {}).get("player_url") or ""
except Exception as e:
    log("json:", e)
log("player_url:", player_url)
if player_url:
    st, f, body = get(player_url, base + "/")
    emb = re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", body)
    log("  embed -> %s (%s chars), iframes: %d" % (st, len(body), len(emb)))
    if emb:
        e = emb[0].replace("&amp;", "&")
        log("  vimeos:", e[:90])
        st2, f2, vbody = get(e, player_url)
        log("  vimeos -> %s (%s chars)" % (st2, len(vbody)))
        log("  body:", brief(vbody, 700))
        log("  m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", vbody)))[:3])
        log("  eval/pack:", bool(re.search(r"eval\(function\(p,a,c,k,e", vbody)))
        log("  sources:", brief(", ".join(re.findall(r"(?:file|source|src)\s*[:=]\s*[\"']([^\"']{12,140})", vbody))[:400], 400))
        log("  scripts:", [x[:90] for x in re.findall(r'<script[^>]*src="([^"]+)"', vbody)][:6])

# ------------------------------------------------------------------ CINEHDPLUS
log("\n################# CINEHDPLUS goto body")
page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, page = get(page_url, "https://cinehdplus.org/")
tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)
for u, domain in tabs[:3]:
    st1, f1, pl = get("https:" + u, page_url)
    g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)
    if not g:
        log("  %s sin goto; body: %s" % (domain, brief(pl, 300)))
        continue
    gurl = "https://api.cinehdplus.org/ir/" + g[0].replace("&amp;", "&")
    st2, f2, gbody = get(gurl, "https:" + u)
    log("\n  %s goto -> %s (%s chars) final=%s" % (domain, st2, len(gbody), f2[:90]))
    log("   body:", brief(gbody, 500))
    log("   urls:", sorted(set(re.findall(r"https?://[^\"'\s<>]{10,120}", gbody)))[:5])
    log("   meta:", re.findall(r'<meta[^>]+refresh[^>]*>', gbody)[:2])

# ------------------------------------------------------------------ LAMOVIE
log("\n################# LAMOVIE")
base = "https://lamovie.org"
st, f, body = get(base + "/peliculas/", base + "/")
log("/peliculas/ -> %s (%s chars)" % (st, len(body)))
i = body.find("Películas recién")
log("  chunk:", brief(body[max(0, i - 200):i + 2200], 2200))
st, f, body2 = get(base + "/", base + "/")
log("\n  home cards:", brief(", ".join(re.findall(r"<a[^>]+href=\"([^\"]+)\"[^>]*class=\"[^\"]*card[^\"]*\"", body2))[:600]))
log("  home hrefs:", sorted(set(re.findall(r'href="(https://lamovie\.org/[^"?#]{4,70})"', body2)))[:12])
log("  post ids:", sorted(set(re.findall(r"post-(\d+)", body2)))[:10])

try:
    import traceback
except Exception:
    traceback = None
open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
