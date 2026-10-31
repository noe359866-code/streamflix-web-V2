// Sonda Playwright: qué URL de video pide realmente el player de LACartoons.
const { chromium } = require('playwright');
const fs = require('fs');

const OUT = [];
const log = (...a) => OUT.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));

const PAGES = [
  'https://www.lacartoons.com/serie/capitulo/2864?t=1',
  'https://www.lacartoons.com/serie/capitulo/318?t=1',
];

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  for (const url of PAGES) {
    const ctx = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
      locale: 'es-ES',
    });
    const page = await ctx.newPage();
    const seen = new Set();
    const media = [];

    page.on('request', (r) => {
      const u = r.url();
      if (/\.m3u8|\.mpd|master\.|video\/|\.ts(\?|$)|\.mp4/.test(u)) media.push([r.method(), u.slice(0, 300)]);
    });
    page.on('response', async (res) => {
      const u = res.url();
      if (/\/api\/v1\//.test(u) && !seen.has(u)) {
        seen.add(u);
        let body = '';
        try {
          body = (await res.text()).slice(0, 160);
        } catch (e) {
          body = '(sin cuerpo)';
        }
        media.push([`API ${res.status()}`, u.slice(0, 200), body]);
      }
    });
    page.on('console', (m) => {
      if (m.type() === 'error') log('  console.error:', m.text().slice(0, 200));
    });
    page.on('pageerror', (e) => log('  pageerror:', String(e).slice(0, 200)));

    log('\n===== ' + url);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (e) {
      log('  goto:', String(e).slice(0, 160));
    }
    // intenta pulsar el play del iframe/player
    await page.waitForTimeout(6000);
    for (const sel of ['iframe', 'video', '.vds-play-button', '[aria-label*="lay" i]']) {
      try {
        if (sel === 'iframe') {
          const fr = page.frames().find((f) => /rpmvid/.test(f.url()));
          if (fr) {
            log('  iframe frame:', fr.url());
            await fr.evaluate(() => {
              const v = document.querySelector('video');
              if (v) {
                v.muted = true;
                v.play().catch(() => {});
              }
              document.querySelectorAll('[data-media-play-button],.vds-play-button,button').forEach((b) => {
                try {
                  b.click();
                } catch (e) {}
              });
            });
          }
        } else {
          await page.evaluate((s) => {
            document.querySelectorAll(s).forEach((b) => {
              try {
                b.click();
              } catch (e) {}
            });
          }, sel);
        }
      } catch (e) {
        log('  click', sel, String(e).slice(0, 120));
      }
    }
    await page.waitForTimeout(14000);

    // estado del player dentro del iframe
    for (const fr of page.frames()) {
      if (!/rpmvid/.test(fr.url())) continue;
      try {
        const info = await fr.evaluate(() => {
          const v = document.querySelector('video');
          const players = Array.from(document.querySelectorAll('*'))
            .filter((e) => e.tagName.includes('-') && (e.tagName.startsWith('MEDIA-') || e.tagName === 'VT-MEDIA'))
            .map((e) => ({
              tag: e.tagName,
              src: e.src || null,
              state: e.state ? { src: e.state.source?.src, title: e.state.title } : null,
            }));
          return { videoSrc: v ? v.currentSrc || v.src : null, players, html: document.body.innerHTML.length };
        });
        log('  player:', JSON.stringify(info).slice(0, 900));
      } catch (e) {
        log('  eval frame:', String(e).slice(0, 120));
      }
    }

    log('  --- peticiones de media ---');
    for (const m of media) log('   ', m.join(' | '));
    await ctx.close();
  }
  await browser.close();
  fs.writeFileSync('/tmp/out.txt', OUT.join('\n').slice(0, 200000));
})().catch((e) => {
  OUT.push('FATAL ' + String(e).slice(0, 500));
  fs.writeFileSync('/tmp/out.txt', OUT.join('\n'));
});
