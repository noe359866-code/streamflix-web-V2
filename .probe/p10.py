import re, urllib.request, gzip, subprocess, hashlib, binascii, os

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="https://cubeembed.rpmvid.com/", accept="application/json,*/*"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9",
               "Referer": ref, "Origin": "https://cubeembed.rpmvid.com"}
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=35) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, "ERR " + str(e)


def interesting(b):
    if not b:
        return False
    if b[:1] in (b"{", b"["):
        return True
    return b"http" in b or b"m3u8" in b or b"mp4" in b


def aes(data, key, iv, cipher="aes-128-cbc"):
    if not data or len(data) % 16 or len(key) not in (16, 24, 32):
        return None
    try:
        p = subprocess.run(["openssl", "enc", "-d", "-" + cipher, "-K", key.hex(), "-iv", iv.hex(), "-nopad"],
                           input=data, capture_output=True, timeout=20)
        return p.stdout
    except Exception:
        return None


C = "dkwyp"
st1, f1 = get("https://cubeembed.rpmvid.com/api/v1/folder?id=%s" % C)
st2, f2 = get("https://cubeembed.rpmvid.com/api/v1/folder?id=%s" % C)
st3, info = get("https://cubeembed.rpmvid.com/api/v1/info?id=%s" % C)
log("folder#1 %s %r" % (st1, f1[:80]))
log("folder#2 %s %r" % (st2, f2[:80]))
log("info   %s len=%s head=%s" % (st3, len(info), info[:64]))

try:
    P = binascii.unhexlify(info.strip())
except Exception as e:
    P = b""
log("payload bytes:", len(P), P[:16].hex())

keys = {}
if re.fullmatch(r"[0-9a-fA-F]{32}", f1.strip()):
    keys["folder1"] = binascii.unhexlify(f1.strip())
if re.fullmatch(r"[0-9a-fA-F]{32}", f2.strip()):
    keys["folder2"] = binascii.unhexlify(f2.strip())
keys["md5(code)"] = hashlib.md5(C.encode()).digest()
keys["md5(rpmvid)"] = hashlib.md5(b"rpmvid").digest()
keys["md5(cubeembed)"] = hashlib.md5(b"cubeembed").digest()
keys["zeros"] = b"\0" * 16

ivs = {
    "zero": b"\0" * 16,
    "first16": P[:16],
    "last16": P[-16:],
    "md5(code)": hashlib.md5(C.encode()).digest(),
}

# 1) prueba XOR simple
for name, k in keys.items():
    x = bytes(c ^ k[i % len(k)] for i, c in enumerate(P))
    if interesting(x):
        log("XOR %s -> %r" % (name, x[:200]))
for shift in range(0, 4):
    x = bytes(c ^ P[i + 4] if i + 4 < len(P) else 0 for i, c in enumerate(P))
    if interesting(x):
        log("XOR+4 -> %r" % x[:120])
        break

# 2) AES con y sin prefijo IV
for kn, k in keys.items():
    for ivn, iv in ivs.items():
        for label, data in (("whole", P), ("tail", P[16:])):
            out = aes(data, k, iv)
            if out and interesting(out):
                log("AES128 hit key=%s iv=%s (%s): %r" % (kn, ivn, label, out[:300]))
        out = aes(P, k, iv + b"\0" * 16, "aes-256-cbc")
        if out and interesting(out):
            log("AES256 hit key=%s iv=%s: %r" % (kn, ivn, out[:300]))

# 3) el propio payload como clave/iv: IV del prefijo
for ivn, iv in ivs.items():
    out = aes(P[16:], P[:16], iv)
    if out and interesting(out):
        log("AES128 autokey iv=%s: %r" % (ivn, out[:300]))

log("\nfin")
open("/tmp/out.txt", "w").write("\n".join(OUT)[:120000])
