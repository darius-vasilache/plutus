#!/usr/bin/env node
'use strict';
// A pulled attachment is stored only when it is what its record says: the
// record's own file type wins over the label inside the downloaded file (an
// "HTML" label must never make a receipt render as a page), a file that is
// neither a PDF, PNG nor JPG is refused, and bytes that do not match the
// record's content hash (SHA-256, or the FNV fallback) are refused. Real
// WebCrypto; the app runs in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');
const src = require('./app-source').appSource();
const noop = () => {};
const C = {
  console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date, AbortController,
  Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, btoa, ReadableStream, Blob,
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

const PASS = 'attachment test passphrase';
const bytes = Buffer.from('%PDF-1.4 invented receipt');
const sha = createHash('sha256').update(bytes).digest('hex');

async function remoteFile(label) {
  const plain = JSON.stringify(Object.assign({ v: 1, b64: bytes.toString('base64') }, label));
  return C.syncEncryptEnvelope(plain, PASS);
}

async function pull(meta, label) {
  const env = await remoteFile(label);
  C.syncRemoteDownload = () => Promise.resolve(env);
  return C.syncPullAttachment(C.syncDefaultConfig(), PASS, meta);
}

(async () => {
  const meta = { name: 'receipt.pdf', mime: 'application/pdf', size: bytes.length, hash: sha };
  // The record's type wins over the file's own label.
  const r1 = await pull(meta, { name: 'receipt.pdf', mime: 'text/html' });
  assert.equal(r1.blob.type, 'application/pdf');
  assert.equal(r1.meta.mime, 'application/pdf');
  // Neither the record nor the file names an allowed type: refused.
  await assert.rejects(pull(Object.assign({}, meta, { mime: 'text/html' }), { mime: 'text/html' }), /not a PDF, PNG or JPG/);
  // Bytes that do not match the record's hash: refused.
  await assert.rejects(pull(Object.assign({}, meta, { hash: 'ab'.repeat(32) }), { mime: 'application/pdf' }), /does not match its record/);
  // The FNV fallback hash (devices without WebCrypto) verifies too.
  const fnv = C.attFnvHex(bytes);
  assert.equal(fnv.length, 16);
  const r2 = await pull(Object.assign({}, meta, { hash: fnv }), { mime: 'application/pdf' });
  assert.equal(r2.meta.hash, fnv);
  await assert.rejects(pull(Object.assign({}, meta, { hash: '0123456789abcdef' }), { mime: 'application/pdf' }), /does not match/);
  assert.equal(await C.attHashMatches(bytes, sha), true);
  assert.equal(await C.attHashMatches(bytes, 'ab'.repeat(32)), false);
  console.log('attachment pull validation checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
