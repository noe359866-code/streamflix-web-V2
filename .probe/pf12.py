import re, json, urllib.request, urllib.parse, gzip, ssl, traceback

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
T = 15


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


def brief(t, n=400):
    return (t or "").replace("\n", " ")[:n]


base = "https://lamovie.org"
try:
    log("################# LAMOVIE siteConfig")
    st, f, page = req(base + "/series/visionquest-2026/", base + "/")
    log("ficha -> %s (%s chars) final=%s" % (st, len(page), f[:70]))
    for m in re.finditer(r"window\.siteConfig\.([A-Za-z_]+)\s*=\s*", page):
        val = page[m.end():m.end() + 160].split("</script>")[0]
        log("  %-14s %s" % (m.group(1), brief(val, 150)))
    cfg = re.search(r"siteConfig\s*=\s*(\{.*?\});\s*</script>", page, re.S)
    log("  config inicial:", brief(cfg.group(1), 600) if cfg else "(no)")
    log("  apiUrl:", re.findall(r"apiUrl['\"]?\s*[:=]\s*['\"]([^'\"]+)", page)[:3])
    log("  fastApi:", re.findall(r"fastApi['\"]?\s*[:=]\s*['\"]([^'\"]+)", page)[:3])
except Exception:
    log("LM1 ERROR:", traceback.format_exc()[:400])

try:
    log("\n################# LAMOVIE endpoints /single")
    st, f, js = req(base + "/wp-content/themes/lamovie/assets/build/static/assets/app.js?v=1787967824",
                    base + "/", "text/javascript,*/*")
    log("app.js %s (%s chars)" % (st, len(js)))
    paths = sorted(set(re.findall(r"apiPath:\s*[`'\"]([^`'\"]{2,60})[`'\"]", js)))
    log("apiPath:", paths[:30])
    for m in list(re.finditer(r"/single/[a-z/\-_]+", js))[:12]:
        log("  single:", brief(js[max(0, m.start() - 120):m.start() + 160], 280))
except Exception:
    log("LM2 ERROR:", traceback.format_exc()[:400])

try:
    log("\n################# LAMOVIE pruebas API")
    for u in ["/wp-json/wpf/v1/single/post?slug=visionquest-2026",
              "/wp-json/wpf/v1/single/post?_id=visionquest-2026",
              "/wp-json/wpf/v1/single?slug=visionquest-2026",
              "/wp-json/wpf/v1/search?q=animales",
              "/wp-json/wpf/v1/search?s=animales",
              "/wp-json/wpf/v1/posts?search=animales"]:
        st, f, b = req(base + u, base + "/", "application/json")
        log("  %-52s -> %s %s" % (u, st, brief(b, 200)))
    st, f, b = req(base + "/wp-json/wpf/v1/episodes?post_id=1&season=1", base + "/", "application/json")
    log("  episodes -> %s %s" % (st, brief(b, 200)))
except Exception:
    log("LM3 ERROR:", traceback.format_exc()[:400])
