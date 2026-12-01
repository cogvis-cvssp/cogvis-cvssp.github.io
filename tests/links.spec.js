// Visits every project page and checks that every link, image, script and
// stylesheet on it works.
//
//   npm test                 # full run, including external URLs
//   npm run test:offline     # skip external URLs (SKIP_EXTERNAL=1)
//
// Rules:
//  - internal links must resolve (file exists) and #fragments must match an id
//  - href="#" is a placeholder and fails (use a non-clickable "Coming Soon"
//    <span aria-disabled="true"> instead, see .claude/skills/add-paper)
//  - external links must not return 404/410/5xx (403/429 etc. are tolerated:
//    many sites block bots)
//  - no broken images/media/scripts/styles, no failed same-origin requests
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKIP_EXTERNAL = !!process.env.SKIP_EXTERNAL;

// Project pages: every papers/<slug>/ plus the standalone project sites.
const pages = [
  ...fs.readdirSync(path.join(ROOT, 'papers'), { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(ROOT, 'papers', d.name, 'index.html')))
    .map(d => `/papers/${d.name}/`),
  '/signgpt/index.html',
  '/BackTranslation2/index.html',
];

const BROKEN = new Set([404, 410, 451]);
const externalCache = new Map();

async function checkExternal(request, url) {
  if (!externalCache.has(url)) {
    externalCache.set(url, (async () => {
      let last = 'no response';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await request.get(url, { timeout: 20_000, maxRedirects: 5 });
          const s = res.status();
          if (!BROKEN.has(s) && s < 500) return null;
          last = `HTTP ${s}`;
        } catch (e) {
          last = e.message.split('\n')[0];
        }
      }
      return last;
    })());
  }
  return externalCache.get(url);
}

for (const pagePath of pages) {
  test(`links work on ${pagePath}`, async ({ page, request, baseURL }) => {
    const problems = [];
    const failedRequests = [];

    page.on('response', r => {
      if (r.url().startsWith(baseURL) && r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`);
    });

    await page.goto(pagePath, { waitUntil: 'load' });
    const pageUrl = page.url();
    // HOLD_MS=5000 keeps each page open after loading so it can be inspected.
    if (process.env.HOLD_MS) await page.waitForTimeout(Number(process.env.HOLD_MS));

    // --- anchors ---
    const anchors = await page.$$eval('a', as => as.map(a => ({
      raw: a.getAttribute('href'),
      href: a.href,
      text: a.textContent.trim().replace(/\s+/g, ' ').slice(0, 40),
    })));
    const ids = new Set(await page.$$eval('[id]', els => els.map(e => e.id)));

    const internalToCheck = new Map();
    const externalToCheck = new Set();

    for (const a of anchors) {
      const label = `"${a.text}" (${a.raw})`;
      if (a.raw === null) continue; // e.g. disabled <a> without href
      if (a.raw.trim() === '' || a.raw.trim() === '#') {
        problems.push(`placeholder link ${label}`);
        continue;
      }
      if (/^(mailto:|tel:|javascript:)/i.test(a.raw)) {
        if (/^javascript:/i.test(a.raw)) problems.push(`javascript: link ${label}`);
        continue;
      }
      const u = new URL(a.href);
      if (u.origin === new URL(baseURL).origin) {
        if (u.hash && u.pathname === new URL(pageUrl).pathname) {
          const id = decodeURIComponent(u.hash.slice(1));
          if (!ids.has(id) && id !== 'top') problems.push(`anchor #${id} has no matching id ${label}`);
        } else {
          internalToCheck.set(u.origin + u.pathname + u.search + u.hash, label);
        }
      } else if (/^https?:$/.test(u.protocol)) {
        externalToCheck.add(a.href.split('#')[0]);
      }
    }

    // --- internal links resolve (and cross-page fragments exist) ---
    for (const [url, label] of internalToCheck) {
      const u = new URL(url);
      const res = await request.get(u.origin + u.pathname + u.search);
      if (!res.ok()) {
        problems.push(`internal link ${label} -> HTTP ${res.status()}`);
        continue;
      }
      if (u.hash && (res.headers()['content-type'] || '').includes('text/html')) {
        const id = decodeURIComponent(u.hash.slice(1));
        const html = await res.text();
        const re = new RegExp(`\\b(id|name)=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`);
        if (!re.test(html)) problems.push(`fragment #${id} missing on ${u.pathname} ${label}`);
      }
    }

    // --- external links ---
    if (!SKIP_EXTERNAL) {
      const results = await Promise.all([...externalToCheck].map(async url => [url, await checkExternal(request, url)]));
      for (const [url, err] of results) if (err) problems.push(`external link ${url} -> ${err}`);
    }

    // --- embedded resources actually load ---
    const brokenImages = await page.$$eval('img', imgs =>
      imgs.filter(i => i.getAttribute('src') && !(i.complete && i.naturalWidth > 0)).map(i => i.getAttribute('src')));
    for (const src of brokenImages) problems.push(`image failed to load: ${src}`);

    const mediaSrcs = await page.$$eval('video[src], video source[src], audio[src], audio source[src]',
      els => els.map(e => e.src).filter(s => /^https?:/.test(s)));
    for (const src of mediaSrcs) {
      const res = await request.get(src, { headers: { Range: 'bytes=0-0' } });
      if (!res.ok()) problems.push(`media ${src} -> HTTP ${res.status()}`);
    }

    for (const r of failedRequests) problems.push(`failed request ${r}`);

    expect(problems, problems.join('\n')).toEqual([]);
  });
}
