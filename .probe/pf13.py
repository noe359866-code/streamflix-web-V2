import re, json, urllib.request, urllib.parse, gzip, ssl, traceback

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
T = 14


def log(*a):
    OUT.append(" ".join(str(x) for x in a))
    try:
        open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
    except Exception:
        pass


def req(url, ref="", accept="text/html,*/*;q=0.8", data=None, ctype=None):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    body = data.encode() if isinstance(data, str) else data
    r = urllib.request.Request(url, headers=headers, data=body)
    try:
        with urllib.request.urlopen(r, timeout=T, context=CTX) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            b = e.read().decode("utf-8", "replace")
        except Exception:
            b = ""
        return e.code, url, b
    except Exception as e:
        return 0, url, "ERR " + str(e)[:120]


def brief(t, n=300):
    return (t or "").replace("\n", " ")[:n]


base = "https://lamovie.org"
try:
    st, f, js = req(base + "/wp-content/themes/lamovie/assets/build/static/assets/app.js?v=1787967824",
                    base + "/", "text/javascript,*/*")
    paths = sorted(set(re.findall(r"apiPath:\s*[`'\"]([^`'\"]{2,70})[`'\"]", js)))
    log("apiPath (%d): %s" % (len(paths), paths))
    for kw in ["/single", "player", "movie", "serie", "post"]:
        found = sorted(set(re.findall(r"[\"'`](/?[a-z0-9/\-_{}$]*%s[a-z0-9/\-_{}$]*)[\"'`]" % kw, js)))
        log("  ~%s:" % kw, [x for x in found if "/" in x][:20])
except Exception:
    log("JS ERR", traceback.format_exc()[:300])

try:
    log("\n################# pruebas")
    tests = [
        "/wp-json/wpf/v1/single/movie?slug=animales",
        "/wp-json/wpf/v1/single/movie?_id=animales",
        "/wp-json/wpf/v1/single/serie?_id=visionquest-2026",
        "/wp-json/wpf/v1/single/post?postId=1",
        "/wp-api/v1/single/movie?slug=animales",
        "/wp-api/v1/single/serie?_id=visionquest-2026",
        "/wp-api/v1/search?q=animales",
        "/wp-api/v1/autocomplete?q=animales",
        "/wp-json/wpf/v1/autocomplete?q=animales",
        "/wp-json/wpf/v1/single/episodes/list?_id=1&season=1&page=1&postsPerPage=5",
        "/wp-api/v1/single/episodes/list?_id=1&season=1&page=1&postsPerPage=5",
    ]
    for t in tests:
        st, f, b = req(base + t, base + "/", "application/json")
        log("  %-62s -> %s %s" % (t, st, brief(b, 180)))
except Exception:
    log("TEST ERR", traceback.format_exc()[:300])

try:
    log("\n################# ficha y player")
    st, f, page = req(base + "/peliculas/animales-2026/", base + "/")
    log("ficha movie -> %s (%s chars)" % (st, len(page)))
    st, f, page2 = req(base + "/?s=animales", base + "/")
    log("search -> %s (%s chars) links=%s" % (st, len(page2), re.findall(r'href="(https://lamovie\.org/[a-z]+/[^"]{4,60})"', page2)[:6]))
    # ¿la ficha trae un id de post?
    log("  ids:", re.findall(r'(?:post-|post_id["\']?\s*[:=]\s*["\']?)(\d{3,8})', page)[:6])
    log("  og:", re.findall(r'<meta property="og:url" content="([^"]+)"', page)[:2])
except Exception:
    log("FICHA ERR", traceback.format_exc()[:300])
