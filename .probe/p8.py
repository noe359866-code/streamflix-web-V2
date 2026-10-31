import re, urllib.request, gzip

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
OUT = []


def log(*a):
    OUT.append(" ".join(str(x) for x in a))


def get(url, ref="", accept="text/html,*/*;q=0.8"):
    headers = {"User-Agent": UA, "Accept": accept, "Accept-Language": "es-ES,es;q=0.9"}
    if ref:
        headers["Referer"] = ref
    r = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=40) as res:
            raw = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return res.status, res.geturl(), raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, url, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, url, "ERR " + str(e)


st, final, html = get("https://www.lacartoons.com/serie/capitulo/2864?t=1", "https://www.lacartoons.com/")
log("=== chapter %s (%s chars)" % (st, len(html)))

i = html.find("cubeembed")
log("--- alrededor de cubeembed ---")
log(html[max(0, i - 1800):i + 900])

log("\n--- todos los iframe/embed/ok.ru ---")
for m in re.finditer(r"<(iframe|embed|video|source)[^>]*>", html):
    log(m.group(0)[:300])
log("\nok.ru hits:", [m.group(0) for m in re.finditer(r"[^\"'\s]*ok\.ru[^\"'\s]*", html)][:10])
log("\ndata-*:", sorted(set(re.findall(r'(data-[a-z-]{3,20})="', html)))[:30])
log("\nscripts inline con player:", [s[:160] for s in re.findall(r"<script[^>]*>(.{0,200}?)</script>", html, re.S) if "player" in s.lower() or "embed" in s.lower()][:6])
log("\nservidores/opciones:", re.findall(r"(?:Servidor|Opci[oó]n|server|option)[^<]{0,80}", html, re.I)[:12])

open("/tmp/out.txt", "w").write("\n".join(OUT)[:160000])
