import re, json, subprocess, binascii, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
KEY = b"kiemtienmua911ca"
IV = b"1234567890oiuytr"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def http(url, ref="https://cubeembed.rpmvid.com/", accept="*/*", head=False):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers, method="HEAD" if head else "GET")
    try:
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = b"" if head else res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, raw.decode("utf-8", "replace") if raw else ""
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:200]
    except Exception as e:
        return 0, "ERR " + str(e)[:150]


def decrypt(hexstr):
    data = binascii.unhexlify(hexstr.strip())
    p = subprocess.run(["openssl", "enc", "-d", "-aes-128-cbc", "-K", KEY.hex(), "-iv", IV.hex()],
                       input=data, capture_output=True, timeout=20)
    return p.stdout.decode("utf-8", "replace"), p.returncode, p.stderr.decode()[:100]


def info(code):
    st, body = http("https://cubeembed.rpmvid.com/api/v1/info?id=%s" % code, "https://www.lacartoons.com/")
    if st != 200:
        return None, "info %s" % st
    txt, rc, err = decrypt(body)
    if rc != 0 or not txt.strip().startswith("{"):
        return None, "decrypt rc=%s %s %r" % (rc, err, txt[:60])
    try:
        return json.loads(txt), None
    except Exception as e:
        return None, "json %s" % e


for name, code in [("DBZ 1x1", "dkwyp"), ("DBZ 1x2", "9fzca"), ("Coraje 1x1", "fm8vz"), ("Coraje 1x2", "chq6o")]:
    j, err = info(code)
    log("\n===== %s (%s) err=%s" % (name, code, err))
    if not j:
        continue
    log("  claves:", sorted(j.keys()))
    for k in sorted(j.keys()):
        v = j[k]
        if isinstance(v, (str, int, float, bool)) and k != "ads":
            log("   %s = %r" % (k, (v[:140] if isinstance(v, str) else v)))
        elif isinstance(v, (list, dict)):
            log("   %s = %s" % (k, json.dumps(v)[:600]))
    # busca urls
    urls = sorted(set(re.findall(r"https?://[^\"'\s\\]+", json.dumps(j))))
    log("   urls:", [u[:140] for u in urls if not any(x in u for x in ("superagigo", "google", "doubleclick"))][:10])
    m3u8 = [u.replace("\\/", "/") for u in re.findall(r"https?:(?:\\/\\/|//)[^\"'\s]*?\.m3u8[^\"'\s]*", json.dumps(j))]
    for u in m3u8[:2]:
        st, body = http(u, "https://cubeembed.rpmvid.com/")
        log("   M3U8 %s -> %s | %s" % (u[:120], st, body.replace("\n", " ")[:160]))
        if st == 200 and "#EXTM3U" in body:
            first = [l for l in body.splitlines() if l and not l.startswith("#")][:1]
            if first:
                base = u.rsplit("/", 1)[0] + "/"
                vurl = first[0] if first[0].startswith("http") else base + first[0]
                st2, b2 = http(vurl, "https://cubeembed.rpmvid.com/")
                log("     variante %s -> %s | %s" % (vurl[:110], st2, b2.replace("\n", " ")[:120]))

open("/tmp/out.txt", "w").write("\n".join(OUT)[:200000])
