#!/usr/bin/env node
'use strict';
// The static pages (privacy, credits, 404) in a real browser, under their
// own Content-Security-Policy: no inline script runs, nothing violates the
// policy, the cookie banner appears without a stored choice, Decline stores
// it and loads nothing from Google, Accept stores it and asks for gtag.js
// (blocked here) with a page address free of query strings.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-static-pages');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-static-pages');
  for (const page of ['/privacy.html?utm=x', '/credits.html', '/404.html']) {
    const ctx = await browser.newContext();
    const tab = await ctx.newPage();
    const errors = [];
    const google = [];
    tab.on('pageerror', e => errors.push(e.message));
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => { google.push(r.request().url()); return r.abort(); });
    await tab.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
    });
    await tab.goto(base + page, { waitUntil: 'load' });
    await tab.waitForFunction(() => document.getElementById('cookie-banner') && !document.getElementById('cookie-banner').hidden);
    assert.ok(await tab.evaluate(() => Array.isArray(window.dataLayer) && window.dataLayer.some(a => a[0] === 'consent' && a[1] === 'default')),
      page + ': consent default ran before anything else');
    await tab.click('#cookie-decline');
    assert.equal(await tab.evaluate(() => document.getElementById('cookie-banner').hidden), true);
    assert.equal(await tab.evaluate(() => JSON.parse(localStorage.getItem('inoculens.consent.v1')).choice), 'declined');
    assert.deepEqual(google, [], page + ': nothing requested from Google after Decline');
    // Accept on a fresh visit.
    await tab.evaluate(() => localStorage.removeItem('inoculens.consent.v1'));
    await tab.reload({ waitUntil: 'load' });
    await tab.waitForFunction(() => !document.getElementById('cookie-banner').hidden);
    await tab.click('#cookie-accept');
    await tab.waitForTimeout(300);
    assert.ok(google.some(u => u.startsWith('https://www.googletagmanager.com/gtag/js?id=')), page + ': gtag.js requested after Accept');
    const cfg = await tab.evaluate(() => window.dataLayer.map(a => Array.prototype.slice.call(a)).find(a => a[0] === 'config'));
    assert.ok(cfg && !/[?#]/.test(cfg[2].page_location), page + ': page address without query: ' + (cfg && cfg[2].page_location));
    assert.deepEqual(await tab.evaluate(() => window.__csp), [], page + ': no CSP violations');
    assert.deepEqual(errors, [], page + ': no page errors');
    await ctx.close();
  }
  await browser.close();
  server.close();
  console.log('browser-static-pages: OK');
})().catch(e => { console.error(e); server.close(); process.exit(1); });
