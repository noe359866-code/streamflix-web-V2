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


# ------------------------------------------------------------------ CINEHDPLUS
log("################# CINEHDPLUS goto completo")
page_url = "https://cinehdplus.org/pelicula-282119/un-taxi-en-tokio/"
st, f, page = get(page_url, "https://cinehdplus.org/")
tabs = re.findall(r'data-url="(//api\.cinehdplus\.org/ir/player\.php\?h=[^"]+)"[^>]*data-domain="([^"]*)"', page)
u, domain = tabs[0]
st1, f1, pl = get("https:" + u, page_url)
g = re.findall(r"(?:src|href)=\"(goto\.php\?h=[^\"]+)\"", pl)[0].replace("&amp;", "&")
gurl = "https://api.cinehdplus.org/ir/" + g
st2, f2, gbody = get(gurl, "https:" + u)
log("%s -> %s (%s chars)" % (domain, st2, len(gbody)))
log("BODY:\n" + gbody[:4200])

# ------------------------------------------------------------------ PELISFORTE destinos
log("\n################# PELISFORTE destinos finales")
pf = "https://www2.pelisforte.se"
st, f, page = get(pf + "/pelicula/amos-del-universo-2026-1782087198", pf + "/portal003")
ifr = list(dict.fromkeys(re.findall(r'<iframe[^>]*\bsrc="([^"]+)"', page)))
for u in ifr[:3]:
    h = re.search(r"\?h=([^&]+)", u).group(1)
    st, f, body = get("https://mp4.nu/r.php?h=" + h, "https://mp4.nu/")
    log("\n  r.php final=%s (%s chars)" % (f[:90], len(body)))
    log("   m3u8:", sorted(set(re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", body)))[:3])
    log("   iframes:", re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", body)[:2])
    if "byseraguci" in f:
        st2, f2, b2 = get(f, "https://mp4.nu/")
        log("   byse -> %s (%s chars)" % (st2, len(b2)))
        log("   byse m3u8/urls:", sorted(set(re.findall(r"https?://[^\"'\s\\]+(?:\.m3u8|\.mp4)[^\"'\s\\]*", b2)))[:3])
    if "okhd.nu" in f:
        st2, f2, b2 = get(f, "https://mp4.nu/")
        log("   okhd -> %s (%s chars)" % (st2, len(b2)))
        log("   okhd m3u8/urls:", sorted(set(re.findall(r"https?://[^\"'\s\\]+(?:\.m3u8|\.mp4)[^\"'\s\\]*", b2)))[:3])
        log("   okhd body:", brief(b2, 400))

# ------------------------------------------------------------------ PELISJUANITA
log("\n################# PELISJUANITA (vimeos + series)")
base = "https://pelisjuanita.org"
st, f, body = get("https://vimeos.net/embed-2nulhg4mnuz7.html?cf=x", base + "/")
log("vimeos sin cf -> %s (%s chars)" % (st, len(body)))
st, f, j = get(base + "/api/rest/v1/content/movie/spider-man-un-nuevo-dia-2026", base + "/", "application/json")
pu = (json.loads(j).get("item") or {}).get("player_url")
st, f, pl = get(pu, base + "/")
emb = re.findall(r"<iframe[^>]*\bsrc=[\"']([^\"']+)", pl)[0].replace("&amp;", "&")
st, f, vb = get(emb, pu)
m = re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", vb)
log("vimeos embed -> %s, m3u8: %s" % (st, m[:1]))
if m:
    st2, f2, mb = get(m[0], emb)
    log("  master -> %s (%s chars)" % (st2, len(mb)))
    log("  ", mb[:600].replace("\n", " "))
# serie
st, f, body = get(base + "/api/rest/v1/search?q=anatomia", base + "/", "application/json")
try:
    items = json.loads(body).get("items") or []
    ser = [i for i in items if i.get("kind") == "series"]
    log("series encontradas:", [(i.get("slug"), i.get("url")) for i in ser][:2])
    if ser:
        slug = ser[0]["slug"]
        st, f, jj = get(base + "/api/rest/v1/content/series/" + slug, base + "/", "application/json")
        d = json.loads(jj)
        log("  content series -> %s claves=%s" % (st, list(d.keys())[:8]))
        it = d.get("item") or {}
        log("  items: player_url=%s seasons=%s eps=%s" % (it.get("player_url"), it.get("number_of_seasons"), it.get("number_of_episodes")))
        st, f, ee = get(base + "/api/rest/v1/episodes?item_id=%s&season=1&limit=3&page=1" % it.get("catalog_item_id"), base + "/", "application/json")
        log("  episodes -> %s %s" % (st, brief(ee, 500)))
except Exception as e:
    log("  err", e, brief(body, 200))

# ------------------------------------------------------------------ LAMOVIE
log("\n################# LAMOVIE")
base = "https://lamovie.org"
st, f, home = get(base + "/", base + "/")
i = home.find("recién añadidas")
log("home chunk:", brief(home[max(0, i - 100):i + 1600], 1700))
st, f, s = get(base + "/?s=animales", base + "/")
log("\n?s=animales -> %s (%s chars)" % (st, len(s)))
log("  hrefs:", sorted(set(re.findall(r'href="(https://lamovie\.org/[^"?#]{4,80})"', s)))[:15])
st, f, ty = get(base + "/wp-json/wp/v2/types", base + "/", "application/json")
try:
    j = json.loads(ty)
    log("  tipos:", {k: v.get("rest_base") for k, v in j.items()})
except Exception:
    log("  tipos:", brief(ty, 300))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
