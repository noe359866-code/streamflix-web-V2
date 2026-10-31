import re, json, subprocess, binascii, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
KEY = b"kiemtienmua911ca"
IV = b"1234567890oiuytr"
B = "https://cubeembed.rpmvid.com"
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
        return e.code, e.read().decode("utf-8", "replace")[:160]
    except Exception as e:
        return 0, "ERR " + str(e)[:150]


def dec(hexstr):
    data = binascii.unhexlify(hexstr.strip())
    p = subprocess.run(["openssl", "enc", "-d", "-aes-128-cbc", "-K", KEY.hex(), "-iv", IV.hex()],
                       input=data, capture_output=True, timeout=20)
    return p.stdout.decode("utf-8", "replace")


def video(code):
    st, body = http(B + "/api/v1/video?id=%s" % code, "https://www.lacartoons.com/")
    return json.loads(dec(body)) if st == 200 else {}


for label, code in [("DBZ 1x1", "dkwyp"), ("Coraje 1x1", "fm8vz")]:
    j = video(code)
    log("\n===== %s (%s)" % (label, code))
    log("  claves:", sorted(j.keys()))
    for k in sorted(j.keys()):
        v = j[k]
        if isinstance(v, str) and len(v) > 220:
            v = v[:220] + "..."
        if k not in ("player", "ads", "streamingConfig", "metric", "delivery"):
            log("   %-20s %s" % (k, json.dumps(v, ensure_ascii=False)[:300]))
    log("   delivery:", json.dumps(j.get("delivery"), ensure_ascii=False)[:300])

    cands = []
    for k, v in j.items():
        if isinstance(v, str) and ".m3u8" in v:
            cands.append((k, v.replace("\\/", "/")))
    ct = (j.get("delivery") or {}).get("capacityToken")
    for k, path in cands:
        url = path if path.startswith("http") else B + path
        for suffix in ["", "?capacityToken=%s" % ct if ct else "", "&capacityToken=%s" % ct if ct else ""]:
            u = url + suffix
            st, body = http(u, "https://cubeembed.rpmvid.com/")
            ok = st == 200 and "#EXTM3U" in body
            log("   %-22s %-6s %s" % (k, st, u[-90:]))
            if ok:
                log("      PLAYLIST:", body.replace("\n", " ")[:300])
                line = [l for l in body.splitlines() if l and not l.startswith("#")][:1]
                if line:
                    base = u.rsplit("/", 1)[0] + "/"
                    vu = line[0] if line[0].startswith("http") else base + line[0]
                    st2, b2 = http(vu, "https://cubeembed.rpmvid.com/")
                    log("      variante %s -> %s | %s" % (vu[-90:], st2, b2.replace("\n", " ")[:140]))
                break

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
