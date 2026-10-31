import re, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="https://cubeembed.rpmvid.com/", accept="*/*"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=30) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.headers.get("Content-Type", ""), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, "", e.read().decode("utf-8", "replace")[:200]
    except Exception as e:
        return 0, "", "ERR " + str(e)[:120]


C = "dkwyp"
LC = "https://www.lacartoons.com/serie/capitulo/2864?t=1"
B = "https://cubeembed.rpmvid.com"

cands = [
    B + "/hls/%s/master.m3u8" % C,
    B + "/hls/%s/index.m3u8" % C,
    B + "/hls/master.m3u8?code=%s" % C,
    B + "/hls/master.m3u8?id=%s" % C,
    B + "/hlsmod/%s/master.m3u8" % C,
    B + "/gg/%s/master.m3u8" % C,
    B + "/gg/master.m3u8?id=%s" % C,
    B + "/gg/master.m3u8?code=%s" % C,
    B + "/cf-master.m3u8?id=%s" % C,
    B + "/cf-master.m3u8?code=%s" % C,
    B + "/master.m3u8?id=%s" % C,
    B + "/api/v1/info?id=%s&api=1" % C,
    B + "/api/v1/info?id=%s&r=%s" % (C, LC),
    B + "/api/v1/video?id=%s&api=1" % C,
    B + "/api/v1/video?id=%s&dl=1" % C,
    B + "/api/v1/player?t=%s&api=1" % C,
]
for u in cands:
    for ref in (B + "/", LC):
        st, ct, body = get(u, ref)
        tag = "LC-ref" if ref == LC else "self-ref"
        interesting = st == 200 and ("m3u8" in body or body.strip().startswith("{") or body.strip().startswith("#EXTM3U"))
        log("%-3s %-8s %-55s %-28s %s" % (st, tag, u.replace(B, ""), ct[:26], body.replace("\n", " ")[:110]))
        if interesting and "#EXTM3U" in body:
            log("   !!! PLAYLIST:\n", body[:400])

# ¿la web de LC expone algún endpoint nuevo?
st, ct, body = get("https://www.lacartoons.com/serie/capitulo/2864?t=1", "")
log("\nLC chapter %s, %s chars" % (st, len(body)))
log("  scripts src:", re.findall(r'<script[^>]*src="([^"]+)"', body)[:10])
log("  rpmvid refs:", sorted(set(re.findall(r"[a-z0-9.-]*rpmvid[a-z0-9./?=_-]*", body)))[:10])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
