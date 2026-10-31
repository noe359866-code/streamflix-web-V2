/* Sonda 15: configuración del reproductor azaku de mytsumi. */
'use strict';

const clip = (s, n = 3800) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

(async () => {
  const player = 'https://mytsumi.com/multiplayer/options.php?server=multi&value=wnYOEYsl3A&bg=https%3A%2F%2Fanimeytx.net%2Fwp-content%2Fuploads%2F2026%2F04%2Fhj2489hj458h9045h045h.jpg';
  const r = await fetch(`https://r.jina.ai/${player}`, {
    headers: { 'User-Agent': UA, 'x-return-format': 'html', Accept: '*/*' },
    signal: AbortSignal.timeout(35000),
  });
  const body = await r.text();
  console.log('len', body.length);
  const scripts = [...body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  console.log('scripts:', scripts.length);
  scripts.forEach((s, i) => {
    const attrs = s[1];
    const code = s[2].trim();
    if (!code) return;
    console.log(`\n--- script ${i} attrs=${clip(attrs, 120)} len=${code.length}`);
    console.log(clip(code, 1400));
  });
  const rest = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
  console.log('\n--- html sin scripts:', clip(rest.replace(/<style[\s\S]*?<\/style>/gi, ' '), 2000));
  for (const kw of ['m3u8', 'file', 'source', 'token', 'hls', 'stream', 'videoUrl']) {
    const i = body.indexOf(kw);
    if (i >= 0) console.log(`\n[${kw}]`, clip(body.slice(Math.max(0, i - 200), i + 400), 600));
  }

  console.log('\nDONE');
})();
