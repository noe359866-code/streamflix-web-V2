import re, json, subprocess, binascii, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
KEY = b"kiemtienmua911ca"
IV = b"1234567890oiuytr"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def http(url, ref="https://cubeembed.rpmvid.com/", method="GET"):
    headers = {"User-Agent": UA, "Accept": "*/*", "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:200]
    except Exception as e:
        return 0, "ERR " + str(e)[:150]


def dec(hexstr):
    try:
        data = binascii.unhexlify(hexstr.strip())
    except Exception:
        return None
    p = subprocess.run(["openssl", "enc", "-d", "-aes-128-cbc", "-K", KEY.hex(), "-iv", IV.hex()],
                       input=data, capture_output=True, timeout=20)
    return p.stdout.decode("utf-8", "replace")


B = "https://cubeembed.rpmvid.com"
CODE = "dkwyp"

for path in ["/api/v1/video?id=%s" % CODE, "/api/v1/video?id=%s&subs=1" % CODE, "/api/v1/info?id=%s&subs=1" % CODE,
             "/api/v1/folder?id=%s" % CODE]:
    st, body = http(B + path, "https://www.lacartoons.com/")
    log("\n=== %s -> %s (%s)" % (path, st, len(body)))
    if st == 200 and re.fullmatch(r"[0-9a-fA-F\s]{40,}", body or ""):
        txt = dec(body)
        log("  descifrado:", (txt or "")[:1500])
        if txt:
            urls = sorted(set(re.findall(r"https?:\\?/\\?/[^\"'\s,]+", txt)))
            log("  urls:", [u.replace("\\/", "/")[:150] for u in urls][:8])
    else:
        log("  crudo:", body[:200])

# poster -> ??
st, body = http(B + "/api/v1/info?id=%s" % CODE, "https://www.lacartoons.com/")
j = json.loads(dec(body))
poster = j.get("poster", "")
log("\nposter:", poster)
base = poster.rsplit("/", 1)[0]
for cand in ["master.m3u8", "index.m3u8", "playlist.m3u8", "master.txt"]:
    u = B + base + "/" + cand
    st, body = http(u, "https://cubeembed.rpmvid.com/")
    log("  %-60s -> %s %s" % (cand, st, body.replace("\n", " ")[:100]))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
