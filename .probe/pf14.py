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


def req(url, ref="", accept="*/*", data=None, ctype=None):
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
    st, f, b = req(base + "/wp-api/v1/search?q=animales", base + "/", "application/json")
    j = json.loads(b)
    posts = (j.get("data") or {}).get("posts") or []
    log("search -> %s posts=%d" % (st, len(posts)))
    if posts:
        p = posts[0]
        log("  claves post:", sorted(p.keys()))
        log("  post:", brief(json.dumps({k: p.get(k) for k in list(p.keys())[:18]}, ensure_ascii=False), 900))
        pid = p.get("_id")
    else:
        pid = None
    log("\n  pid:", pid)
    for u in ["/wp-api/v1/player?_id=%s" % pid, "/wp-api/v1/single/?_id=%s" % pid,
              "/wp-api/v1/single?_id=%s" % pid, "/wp-api/v1/single/%s" % pid,
              "/wp-api/v1/post/%s" % pid, "/wp-api/v1/player/%s" % pid]:
        st, f, b = req(base + u, base + "/", "application/json")
        log("  GET %-42s -> %s %s" % (u, st, brief(b, 220)))
    for u in ["/wp-api/v1/player", "/wp-api/v1/single/"]:
        st, f, b = req(base + u, base + "/", "application/json", data=json.dumps({"_id": pid}), ctype="application/json")
        log("  POST %-41s -> %s %s" % (u, st, brief(b, 260)))
    # serie: buscar y episodios
    st, f, b = req(base + "/wp-api/v1/search?q=visionquest", base + "/", "application/json")
    try:
        s2 = json.loads(b)
        ps = (s2.get("data") or {}).get("posts") or []
        log("\n  serie search:", [(x.get("_id"), x.get("title"), x.get("type"), x.get("kind")) for x in ps][:3])
        if ps:
            sid = ps[0].get("_id")
            st3, f3, b3 = req(base + "/wp-api/v1/single/episodes/list?_id=%s&season=1&page=1&postsPerPage=5" % sid,
                              base + "/", "application/json")
            log("  episodes -> %s %s" % (st3, brief(b3, 500)))
    except Exception as e:
        log("  serie err", e, brief(b, 200))
except Exception:
    log("ERR", traceback.format_exc()[:600])
