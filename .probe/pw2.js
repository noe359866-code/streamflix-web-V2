// Sonda 2: intercepta WebCrypto dentro del iframe para capturar clave/IV y el JSON descifrado.
const { chromium } = require('playwright');
const fs = require('fs');

const OUT = [];
const log = (...a) => OUT.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
const CH = [
  ['https://www.lacartoons.com/serie/capitulo/2864?t=1', 'dkwyp'],
  ['https://www.lacartoons.com/serie/capitulo/318?t=1', 'fm8vz'],
];

const INIT = () => {
  window.__crypt = { keys: [], decs: [], encs: [], fetches: [], err: [] };
  const push = (k, v) => {
    try {
      window.__crypt[k].push(v);
    } catch (e) {}
  };
  const hex = (buf) => {
    try {
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (e) {
      return 'X';
    }
  };
  try {
    const S = window.crypto.subtle;
    const wrap = (name, kind) => {
      const orig = S[name] && S[name].bind(S);
      if (!orig) return;
      const fn = async function (...args) {
        let rec = { kind };
        try {
          if (kind === 'importKey') rec = { kind, fmt: args[0], alg: args[2] && args[2].name, hex: hex(args[1]) };
          else rec = { kind, alg: args[0] && args[0].name, iv: args[0] && args[0].iv ? hex(args[0].iv) : args[0] && args[0].counter ? hex(args[0].counter) : null };
        } catch (e) {}
        let out;
        try {
          out = await orig(...args);
        } catch (e) {
          push('err', name + ': ' + String(e).slice(0, 160));
          throw e;
        }
        try {
          if (kind === 'decrypt') {
            rec.inLen = args[2] && args[2].byteLength;
            rec.inHex = hex(args[2]).slice(0, 96);
            rec.out = new TextDecoder().decode(out).replace(/[^\x20-\x7e]/g, '.').slice(0, 500);
          }
          if (kind === 'encrypt') rec.outLen = out && out.byteLength;
          push('decs', rec);
        } catch (e) {}
        return out;
      };
      try {
        S[name] = fn;
      } catch (e) {
        try {
          Object.defineProperty(S, name, { value: fn, configurable: true, writable: true });
        } catch (e2) {
          push('err', 'hook ' + name + ': ' + String(e2).slice(0, 120));
        }
      }
    };
    wrap('importKey', 'importKey');
    wrap('decrypt', 'decrypt');
    wrap('encrypt', 'encrypt');
    wrap('deriveKey', 'deriveKey');
    wrap('digest', 'digest');
  } catch (e) {
    push('err', 'subtle: ' + String(e));
  }
  const of_ = window.fetch;
  window.fetch = async function (...a) {
    const url = String(a[0] && a[0].url ? a[0].url : a[0]);
    const res = await of_.apply(this, a);
    try {
      if (/api\/v1\//.test(url)) {
        const clone = res.clone();
        clone
          .text()
          .then((t) => push('fetches', { url: url.slice(0, 120), body: t.slice(0, 120) }))
          .catch(() => {});
      }
    } catch (e) {}
    return res;
  };
};

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  for (const [url, code] of CH) {
    const ctx = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
      locale: 'es-ES',
    });
    await ctx.addInitScript(INIT);
    const page = await ctx.newPage();
    const media = [];
    page.on('request', (r) => {
      const u = r.url();
      if (/\.m3u8|\.mpd|master\.|\.ts(\?|$)|\.mp4|gg\/|hls/.test(u)) media.push(r.method() + ' ' + u.slice(0, 240));
    });

    log('\n===== ' + url + '  (code ' + code + ')');
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (e) {
      log('  goto:', String(e).slice(0, 140));
    }
    await page.waitForTimeout(8000);

    // clic real dentro del iframe del player
    try {
      const el = await page.$('iframe');
      if (el) {
        const box = await el.boundingBox();
        log('  iframe box:', JSON.stringify(box));
        if (box) {
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForTimeout(2500);
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        }
      }
    } catch (e) {
      log('  click:', String(e).slice(0, 120));
    }
    await page.waitForTimeout(12000);

    for (const fr of page.frames()) {
      if (!/rpmvid/.test(fr.url())) continue;
      try {
        const st = await fr.evaluate(() => JSON.stringify(window.__crypt).slice(0, 4000));
        log('  frame ' + fr.url().slice(-12) + ' crypt:', st);
      } catch (e) {
        log('  frame eval:', String(e).slice(0, 160));
      }
      try {
        const v = await fr.evaluate(() => {
          const el = document.querySelector('video');
          return el ? { cur: el.currentSrc, src: el.src, t: el.currentTime, rs: el.readyState } : null;
        });
        log('  video:', JSON.stringify(v));
      } catch (e) {}
    }
    log('  --- media ---');
    for (const m of media) log('   ', m);
    await ctx.close();
  }
  await browser.close();
  fs.writeFileSync('/tmp/out.txt', OUT.join('\n').slice(0, 200000));
})().catch((e) => {
  OUT.push('FATAL ' + String(e).slice(0, 500));
  fs.writeFileSync('/tmp/out.txt', OUT.join('\n'));
});
