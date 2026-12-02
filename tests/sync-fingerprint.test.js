#!/usr/bin/env node
'use strict';
// The passphrase fingerprint shown in the Sync panel comes from the same
// slow key derivation as the encryption key (PBKDF2-SHA256, 600,000 rounds),
// never from a fast hash: whoever sees it must not test passphrase guesses
// faster than the encrypted file allows. Same passphrase, same fingerprint;
// the last answer is remembered. Real WebCrypto in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { webcrypto, pbkdf2Sync, createHash } = require('node:crypto');
const src = require('./app-source').appSource();
const noop = () => {};
const C = {
  console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date, AbortController,
  Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, btoa, ReadableStream,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: webcrypto,
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

(async () => {
  const pass = 'correct horse battery staple';
  const fp = await C.syncFingerprint(pass);
  const want = pbkdf2Sync(pass, 'plutus-sync-fingerprint-v2', 600000, 8, 'sha256').toString('hex').slice(0, 12);
  assert.equal(fp, want.slice(0, 4) + '-' + want.slice(4, 8) + '-' + want.slice(8, 12), 'PBKDF2 with the encryption rounds');
  const fast = createHash('sha256').update('plutus-sync:' + pass).digest('hex').slice(0, 12);
  assert.notEqual(fp.replace(/-/g, ''), fast, 'not the old fast SHA-256 fingerprint');
  assert.equal(C.SYNC_PBKDF2_ITER, 600000);
  assert.strictEqual(C.syncFingerprint(pass), C.syncFingerprint(pass), 'the last answer is remembered');
  assert.notEqual(await C.syncFingerprint(pass + '!'), fp, 'another passphrase, another fingerprint');
  assert.equal(await C.syncFingerprint(''), '');
  console.log('sync fingerprint checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
