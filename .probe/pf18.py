import re, json, base64, codecs, urllib.request, urllib.parse, urllib.error, gzip, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0.0.0 Safari/537.36")
OUT = []
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
T = 12


def log(*a):
    OUT.append(" ".join(str(x) for x in a))
    try:
        open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
    except Exception:
        pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def raw(url, ref="", data=None, ctype=None, follow=True, extra=None):
    headers = {"User-Agent": UA, "Accept": "*/*", "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    if ctype:
        headers["Content-Type"] = ctype
    if extra:
        headers.update(extra)
    body = data.encode() if isinstance(data, str) else data
    r = urllib.request.Request(url, headers=headers, data=body)
    op = urllib.request.build_opener() if follow else OPENER
    try:
        with op.open(r, timeout=T) as res:
            b = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                b = gzip.decompress(b)
            return res.status, res.geturl(), res.headers.get("Location") or "", b.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        try:
            b = e.read().decode("utf-8", "replace")
        except Exception:
            b = ""
        return e.code, url, e.headers.get("Location") or "", b
    except Exception as e:
        return 0, url, "", "ERR " + str(e)[:120]


def brief(t, n=280):
    return (t or "").replace("\n", " ")[:n]


def b64t(t):
    try:
        pad = "=" * (-len(t) % 4)
        return base64.b64decode(t + pad).decode("utf-8", "replace")
    except Exception:
        return ""


# --------------------------------------------------------------- cinehdplus
log("== cinehdplus: vid del ultimo salto ==")
vid = "dWdnY2Y6Ly9pYnIuZmsvci9icnFsMW0yd3Eybm8="
d1 = b64t(vid)
log(" base64 ->", d1)
log(" rot13  ->", codecs.encode(d1, "rot13"))
log(" rot13(b64) ->", codecs.encode(b64t(vid), "rot13"))
u1 = codecs.encode(b64t(vid), "rot13")
st, u, loc, body = raw("https://fotise.com", "https://api.cinehdplus.org/",
                       data=urllib.parse.urlencode({"vid": vid, "hash": "318db88f601c97e866e57a524777fdcd"}),
                       ctype="application/x-www-form-urlencoded", follow=False)
log(" fotise POST ->", st, "loc", loc[:200])
if loc:
    st, u, loc2, body = raw(loc, "https://fotise.com/", follow=False)
    log("  voe page ->", st, "len", len(body), "loc", loc2[:120])
    log("  m3u8:", re.findall(r"https?://[^\"'\s]+\.m3u8[^\"'\s]*", body)[:2])
if u1.startswith("http"):
    st, u, loc2, body = raw(u1, "https://api.cinehdplus.org/", follow=True)
    log(" voe directo ->", st, "len", len(body), "m3u8:", re.findall(r"https?://[^\"'\s]+\.m3u8[^\"'\s]*", body)[:2])
    log("  ", brief(body, 300))

# -------------------------------------------------------------------- byse
log("")
log("== byse ===")
BY = "https://byseraguci.com"
st, u, loc, body = raw(BY + "/api/videos/tse927kxyjui/", BY + "/e/tse927kxyjui/AFSDUM-18LA_2.mp4",
                       extra={"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"})
log(" video ->", st, "len", len(body), "playback?", '"playback"' in body)
try:
    j = json.loads(body)
    log("  claves:", sorted(j.keys()))
    log("  playback:", brief(str(j.get("playback")), 200))
except Exception as e:
    log("  ERR", e)
st, u, loc, body = raw(BY + "/api/videos/tse927kxyjui/embed/details", BY + "/e/tse927kxyjui/AFSDUM-18LA_2.mp4",
                       extra={"Accept": "application/json"})
try:
    j = json.loads(body)
    frame = j.get("embed_frame_url")
    log(" frame:", frame)
    fid = re.search(r"/([A-Za-z0-9_-]{4,128})$", frame or "")
    fo = re.match(r"https?://[^/]+", frame or "")
    if frame and fid and fo:
        for ep in ("/api/videos/%s/embed/playback" % fid.group(1), "/api/videos/%s/" % fid.group(1)):
            st, u, loc, body = raw(fo.group(0) + ep, frame, extra={"Accept": "application/json", "X-Embed-Parent": BY + "/e/tse927kxyjui/AFSDUM-18LA_2.mp4"})
            log("  %-40s -> %s %s" % (ep, st, brief(body, 400)))
            log("   m3u8:", re.findall(r"https?://[^\"'\s\\]+\.m3u8[^\"'\s\\]*", body)[:2])
except Exception as e:
    log("  ERR", e, brief(body, 200))

# ------------------------------------------------------------------ lamovie
log("")
log("== lamovie player ==")
LM = "https://lamovie.org"
F = LM + "/peliculas/animales-2026"
combos = [
    "/wp-api/v1/player?id=91024",
    "/wp-api/v1/player?post_id=91024",
    "/wp-api/v1/player?postId=91024",
    "/wp-api/v1/player?_id=91024&key=13f66f3b-27de-46da-8e3a-432dd5146afe",
    "/wp-api/v1/player?_id=91024&_type=movies",
    "/wp-api/v1/player?_id=91024&type=movies",
    "/wp-api/v1/player?slug=animales-2026&type=movies",
    "/wp-api/v1/player/91024",
    "/embed.html?v=1&_id=91024",
    "/embed.html?_id=91024",
    "/wp-api/v1/single/episodes/list?_id=91024&season=1&page=1&postsPerPage=20",
]
for c in combos:
    st, u, loc, body = raw(LM + c, F)
    log("  %-62s -> %s %s" % (c[:62], st, brief(body, 200)))

st, u, loc, jsb = raw(LM + "/wp-content/themes/lamovie/assets/build/static/assets/app.js?v=1787967824", F)
log(" bundle:", st, len(jsb))
for pat in (r"[\"'`]player[\"'`]\s*[,+)]", r"/player\?", r"player\?[^\"'`]{0,90}", r"apiUrl[^,;]{0,90}"):
    for h in list(dict.fromkeys(re.findall(pat, jsb)))[:3]:
        log("  js:", brief(h, 150))
idx = jsb.find("episodes/list")
log("  ctx episodes:", brief(jsb[max(0, idx - 260):idx + 260], 520) if idx > 0 else "n/a")

# --------------------------------------------------------- pelisgo/pelispedia
log("")
log("== pelisgo / pelispedia ==")
for u0 in ("https://pelisgo.online/", "https://www.pelisgo.online/", "https://pelispedia.mov/", "https://www.pelispedia.mov/"):
    st, u, loc, body = raw(u0, u0)
    log("  %-32s -> %s len=%d %s" % (u0, st, len(body), brief(body, 120)))

log("")
log("DONE")
print("\n".join(OUT)[:60000])
