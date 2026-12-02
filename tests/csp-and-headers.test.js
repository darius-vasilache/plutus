#!/usr/bin/env node
'use strict';
// The page must ship a real Content-Security-Policy: scripts only from this
// site plus the two Google hosts the app loads on demand, no inline scripts
// (so injected markup cannot run), and the other directives that stop base-tag
// and form hijacking. Also checks that /account/* gets the same response
// headers as the app shell, and that the CSP meta tag comes before any script.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');

const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
assert.ok(m, 'index.html has a CSP meta tag');
const dirs = {};
m[1].split(';').map(s => s.trim()).filter(Boolean).forEach(d => { const p = d.split(/\s+/); dirs[p[0]] = p.slice(1); });

assert.deepEqual(dirs['default-src'], ["'self'"]);
assert.ok(dirs['script-src'], 'script-src is set');
assert.ok(!dirs['script-src'].includes("'unsafe-inline'") && !dirs['script-src'].includes("'unsafe-eval'"), 'script-src has no unsafe-inline / unsafe-eval');
// Only the two Google script paths the app loads: whole-host allowances on
// these hosts would admit their script gadgets (JSONP endpoints, tag
// containers).
assert.deepEqual(dirs['script-src'].slice().sort(), ["'self'", 'https://accounts.google.com/gsi/', 'https://www.googletagmanager.com/gtag/']);
assert.deepEqual(dirs['base-uri'], ["'self'"]);
assert.deepEqual(dirs['form-action'], ["'self'"]);
assert.ok(dirs['object-src'] && dirs['object-src'].includes('blob:'), 'attachment embeds (blob:) stay allowed');
assert.ok(dirs['img-src'].includes('blob:') && dirs['img-src'].includes('data:'), 'attachment images stay allowed');
assert.ok(dirs['connect-src'].includes('https:'), 'user-chosen WebDAV / S3 hosts still reachable');
assert.deepEqual(dirs['connect-src'], ["'self'", 'https:'], 'no host list next to https: (it would be a no-op that reads like a limit)');

// No executable inline scripts: every <script> either has a src or is JSON-LD data.
const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map(x => x[1]);
assert.ok(scripts.length > 0);
for (const attrs of scripts) {
  assert.ok(/\bsrc=/.test(attrs) || /type="application\/ld\+json"/.test(attrs), 'inline script found: <script' + attrs + '>');
}
// The CSP must be parsed before the first script runs.
assert.ok(html.indexOf('Content-Security-Policy') < html.search(/<script\b/i), 'CSP meta precedes every script');
// Both extracted files exist and the page references them.
for (const f of ['consent-default.js', 'startup-loader.js']) {
  assert.ok(fs.existsSync(path.join(root, 'js', 'boot', f)), 'js/boot/' + f + ' exists');
  assert.ok(html.includes('/js/boot/' + f), 'index.html loads /js/boot/' + f);
}
// The consent default must run before the app scripts and stay synchronous (no defer/async).
const consentTag = /<script src="\/js\/boot\/consent-default\.js[^"]*"([^>]*)>/.exec(html);
assert.ok(consentTag && !/defer|async/.test(consentTag[1]), 'consent default is a blocking script');
assert.ok(html.indexOf('/js/boot/consent-default.js') < html.indexOf('/js/app.js'), 'consent default precedes the app scripts');
// The startup loader starts the intro during parsing: synchronous, right after its markup.
const loaderTag = /<script src="\/js\/boot\/startup-loader\.js[^"]*"([^>]*)>/.exec(html);
assert.ok(loaderTag && !/defer|async/.test(loaderTag[1]), 'startup loader is a blocking script');
assert.ok(html.indexOf('id="app-loader"') < html.indexOf('/js/boot/startup-loader.js'), 'startup loader follows the loader markup');

// Security headers: one rule for every path (the app shell, /account/<id>,
// static pages, assets and 404s), and no other rule repeating any of them,
// so no response carries two values of one header.
const blocks = toml.split('[[headers]]').slice(1).map(b => ({ path: (/for = "([^"]+)"/.exec(b) || [])[1], body: b }));
const all = blocks.find(b => b.path === '/*');
assert.ok(all, 'netlify.toml has a headers block for /*');
const SECURITY = ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy', 'Strict-Transport-Security'];
for (const h of ['X-Frame-Options = "DENY"', 'X-Content-Type-Options = "nosniff"', 'Referrer-Policy', 'Permissions-Policy', 'Strict-Transport-Security = "max-age=']) {
  assert.ok(all.body.includes(h), '/* sets ' + h);
}
for (const b of blocks) {
  if (b === all) continue;
  for (const h of SECURITY) assert.ok(!b.body.includes(h + ' ='), b.path + ' repeats ' + h + ' (set it in /* only)');
}
for (const p of ['/', '/account/*', '/account', '/index.html']) {
  const b = blocks.find(x => x.path === p);
  assert.ok(b && /Cache-Control = "public, max-age=0, must-revalidate"/.test(b.body), p + ' is revalidated on every load');
}
console.log('csp-and-headers: ok');
