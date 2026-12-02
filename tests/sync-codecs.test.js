#!/usr/bin/env node
'use strict';
// The sync codecs use the browser's native encoders (btoa/atob, TextEncoder
// / TextDecoder) for speed, with the JavaScript loops as the fallback. Both
// paths must produce exactly the same bytes and text: encrypted files and
// key derivation depend on them. Includes unpaired surrogates (the loop
// path), astral characters, every base64 padding length, and the refusal of
// malformed base64. Runs js/sync/codecs.js with and without the natives.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'js', 'sync', 'codecs.js'), 'utf8');
const withNatives = { TextEncoder, TextDecoder, btoa, atob, Uint8Array, String, Array, Error };
const jsOnly = { Uint8Array, String, Array, Error };
vm.createContext(withNatives); vm.runInContext(code, withNatives);
vm.createContext(jsOnly); vm.runInContext(code, jsOnly);

const samples = ['a', 'ab', 'abc', 'abcd', 'Finanțe Финансы é', 'pair 😀 ok', 'lone \uD800 high', 'lone \uDC00 low', '\uDBFF', JSON.stringify({ n: 'x'.repeat(5000), e: 'ä€😀' })];
for (const s of samples) {
  const a = Buffer.from(withNatives.syncUtf8Encode(s));
  const b = Buffer.from(jsOnly.syncUtf8Encode(s));
  assert.ok(a.equals(b), 'same UTF-8 bytes for ' + JSON.stringify(s));
  const b64 = withNatives.syncB64encode(a);
  assert.equal(b64, jsOnly.syncB64encode(b), 'same base64 for ' + JSON.stringify(s));
  assert.equal(b64, a.toString('base64'), 'standard base64');
  assert.ok(Buffer.from(withNatives.syncB64decode(b64)).equals(a), 'native decode round-trips');
  assert.ok(Buffer.from(jsOnly.syncB64decode(b64)).equals(a), 'loop decode round-trips');
  assert.equal(withNatives.syncUtf8Decode(a), jsOnly.syncUtf8Decode(b), 'same text back');
}
assert.equal(withNatives.syncUtf8Decode(withNatives.syncUtf8Encode('pair 😀 ok')), 'pair 😀 ok');
for (const bad of ['', 'abc', 'ab=c', 'a@cd', '====']) {
  assert.throws(() => withNatives.syncB64decode(bad), /sync failed/, 'refused: ' + JSON.stringify(bad));
  assert.throws(() => jsOnly.syncB64decode(bad), /sync failed/, 'refused without natives: ' + JSON.stringify(bad));
}
console.log('sync codecs checks passed');
