#!/usr/bin/env node
'use strict';
// No lost update between devices: a records upload that follows a read in
// the same sync flow only lands on the drive version that read saw. WebDAV
// sends If-Match / If-None-Match, Dropbox a rev-checked update or add, and
// Drive and S3 re-read the version right before writing; a moved copy
// rejects with syncRemoteMoved and nothing is written. Also: Drive picks
// the newest of several same-named files, and Dropbox-API-Arg stays
// header-safe for any folder or file name. The app runs in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const src = require('./app-source').appSource();
const noop = () => {};
let fetchImpl = () => Promise.reject(new Error('unset'));
const C = {
  console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date, AbortController,
  Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, atob, btoa, ReadableStream,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: (u, o) => fetchImpl(u, o), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: webcrypto,
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const res = (status, body, headers) => new Response(body == null ? null : body, { status, headers: headers || {} });
const hdr = (o, name) => {
  const h = o && o.headers ? o.headers : {};
  const k = Object.keys(h).find(x => x.toLowerCase() === name.toLowerCase());
  return k ? h[k] : undefined;
};

async function main() {
  // --- WebDAV: If-Match from the read, 412 means it moved.
  const dav = Object.assign(C.syncDefaultConfig(), { provider: 'webdav', url: 'https://dav.test/files', username: 'u', password: 'p', rememberPassword: true, filename: 'plutus.enc.json' });
  let puts = [];
  fetchImpl = (u, o) => {
    if ((o && o.method) === 'GET') return Promise.resolve(res(200, 'cipher', { ETag: '"v1"' }));
    if ((o && o.method) === 'PUT') { puts.push(o); return Promise.resolve(res(412, '')); }
    return Promise.reject(new Error('unexpected ' + u));
  };
  await C.syncRemoteDownload(dav);
  await assert.rejects(C.syncRemoteUpload(dav, 'new', { conditional: true }), e => e.syncRemoteMoved === true);
  assert.equal(hdr(puts[0], 'If-Match'), '"v1"', 'WebDAV writes only over the version it read');
  // Nothing on the drive: create-only.
  puts = [];
  fetchImpl = (u, o) => {
    if ((o && o.method) === 'GET') return Promise.resolve(res(404, ''));
    if ((o && o.method) === 'PUT') { puts.push(o); return Promise.resolve(res(201, '')); }
    return Promise.reject(new Error('unexpected'));
  };
  await assert.rejects(C.syncRemoteDownload(dav), /no backup found/);
  await C.syncRemoteUpload(dav, 'new', { conditional: true });
  assert.equal(hdr(puts[0], 'If-None-Match'), '*', 'a first upload never replaces a file that appeared meanwhile');
  // Unconditional callers (attachments, price data) are unchanged.
  puts = [];
  await C.syncRemoteUpload(dav, 'blob');
  assert.equal(hdr(puts[0], 'If-Match'), undefined);
  assert.equal(hdr(puts[0], 'If-None-Match'), undefined);

  // --- Dropbox: rev-checked update, conflict means it moved; header-safe names.
  const dbx = Object.assign(C.syncDefaultConfig(), { provider: 'dropbox', tokens: { access: 'tok', refresh: '', expiry: Date.now() + 3600000 }, folder: 'Finanțe/Финансы', filename: 'plutus-é.enc.json' });
  let ups = [];
  fetchImpl = (u, o) => {
    if (u.includes('/files/download')) return Promise.resolve(res(200, 'cipher', { 'Dropbox-API-Result': JSON.stringify({ rev: '015abc', name: 'x' }) }));
    if (u.includes('/files/upload')) { ups.push(o); return Promise.resolve(res(409, '{"error_summary":"path/conflict/file/.."}')); }
    return Promise.reject(new Error('unexpected ' + u));
  };
  await C.syncRemoteDownload(dbx);
  await assert.rejects(C.syncRemoteUpload(dbx, 'new', { conditional: true }), e => e.syncRemoteMoved === true);
  const arg = hdr(ups[0], 'Dropbox-API-Arg');
  assert.ok(/^[\x20-\x7e]*$/.test(arg), 'Dropbox-API-Arg is plain ASCII: ' + arg);
  const parsed = JSON.parse(arg);
  assert.deepEqual(parsed.mode, { '.tag': 'update', update: '015abc' });
  assert.equal(parsed.path, '/Finanțe/Финансы/plutus-é.enc.json', 'escaped, not changed');
  assert.doesNotThrow(() => new Headers({ 'Dropbox-API-Arg': arg }), 'the browser accepts the header');
  // Missing file: add mode.
  ups = [];
  fetchImpl = (u, o) => {
    if (u.includes('/files/download')) return Promise.resolve(res(409, '{"error_summary":"path/not_found/"}'));
    if (u.includes('/files/upload')) { ups.push(o); return Promise.resolve(res(200, '{}')); }
    return Promise.reject(new Error('unexpected ' + u));
  };
  await assert.rejects(C.syncRemoteDownload(dbx), /no backup found/);
  await C.syncRemoteUpload(dbx, 'new', { conditional: true });
  assert.equal(JSON.parse(hdr(ups[0], 'Dropbox-API-Arg')).mode, 'add');

  // --- Google Drive: newest same-named file wins; a moved file is not overwritten.
  const gd = Object.assign(C.syncDefaultConfig(), { provider: 'gdrive', tokens: { access: 'tok', refresh: '', expiry: Date.now() + 3600000 }, filename: 'plutus.enc.json' });
  let lists = [], patches = 0, modified = '2025-01-01T00:00:00.000Z';
  fetchImpl = (u, o) => {
    if (u.startsWith('https://www.googleapis.com/drive/v3/files?q=')) {
      lists.push(u);
      return Promise.resolve(res(200, JSON.stringify({ files: [{ id: 'newest', name: 'plutus.enc.json', modifiedTime: modified }, { id: 'older', name: 'plutus.enc.json', modifiedTime: '2024-01-01T00:00:00.000Z' }] })));
    }
    if (u.includes('/files/newest?alt=media')) return Promise.resolve(res(200, 'cipher'));
    if (u.includes('/upload/drive/v3/files/')) { patches++; return Promise.resolve(res(200, '{}')); }
    return Promise.reject(new Error('unexpected ' + u));
  };
  assert.equal(await C.syncRemoteDownload(gd), 'cipher', 'the newest file is the one read');
  assert.ok(decodeURIComponent(lists[0]).includes('orderBy=modifiedTime desc'), 'files come newest first');
  modified = '2025-02-02T00:00:00.000Z'; // another device saved in between
  await assert.rejects(C.syncRemoteUpload(gd, 'new', { conditional: true }), e => e.syncRemoteMoved === true);
  assert.equal(patches, 0, 'nothing written over the newer copy');
  modified = '2025-01-01T00:00:00.000Z';
  await C.syncRemoteDownload(gd);
  await C.syncRemoteUpload(gd, 'new', { conditional: true });
  assert.equal(patches, 1, 'unchanged copy: the upload goes through');

  // --- S3 / MEGA: the version is re-read before writing.
  const s3 = Object.assign(C.syncDefaultConfig(), { provider: 'megas3', endpoint: 'https://s3.test', region: 'eu', bucket: 'b', accessKey: 'AK', secretKey: 'SK', rememberSecret: true, objectKey: 'plutus.enc.json' });
  let s3puts = 0, headEtag = '"e2"';
  fetchImpl = (u, o) => {
    const m = (o && o.method) || 'GET';
    if (m === 'GET') return Promise.resolve(res(200, 'cipher', { ETag: '"e1"' }));
    if (m === 'HEAD') return Promise.resolve(res(200, null, { ETag: headEtag }));
    if (m === 'PUT') { s3puts++; return Promise.resolve(res(200, '')); }
    return Promise.reject(new Error('unexpected'));
  };
  await C.syncRemoteDownload(s3);
  await assert.rejects(C.syncRemoteUpload(s3, 'new', { conditional: true }), e => e.syncRemoteMoved === true);
  assert.equal(s3puts, 0);
  headEtag = '"e1"';
  await C.syncRemoteUpload(s3, 'new', { conditional: true });
  assert.equal(s3puts, 1);

  console.log('sync conditional upload checks passed');
}

main().catch(e => { console.error(e); process.exitCode = 1; });
