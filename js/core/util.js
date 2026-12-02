'use strict';
// Small generic helpers shared by every layer (no DOM, no app state).

// Escape a value for use inside a double-quoted CSS attribute selector
// ([data-x="..."]). Stripping quotes changed the id (wrong match) and a
// backslash or newline could still break the selector.
function cssAttrValue(v) {
  return String(v).replace(/[\\"\n\r\f]/g, function (ch) {
    return ch === '\\' || ch === '"' ? '\\' + ch : '\\' + ch.charCodeAt(0).toString(16) + ' ';
  });
}

// Display-only cleanup for names that come from files, imports or sync:
// drops bidirectional overrides/isolates and control characters so a name
// cannot visually reorder itself (e.g. fake a file extension). Pure.
function safeDisplayName(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
}

// Prototype-less dictionary for maps keyed by user-controlled identifiers
// (account ids, trade ids, ledger codes). A plain {} resolves keys such as
// "__proto__", "constructor" or "toString" through Object.prototype, which
// silently drops entries and can write into the global prototype.
function dict() {
  return Object.create(null);
}

// Deep copy of JSON-shaped data (plain objects, arrays, primitives). Own keys
// only; a "__proto__" key (JSON.parse keeps it as ordinary data) is copied as
// data, never turned into the copy's prototype, and null-prototype objects
// stay null-prototype.
function cloneJson(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    var a = new Array(v.length);
    for (var i = 0; i < v.length; i++) a[i] = cloneJson(v[i]);
    return a;
  }
  var o = Object.getPrototypeOf(v) === null ? Object.create(null) : {};
  var keys = Object.keys(v);
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j];
    if (k === '__proto__') {
      Object.defineProperty(o, k, { value: cloneJson(v[k]), writable: true, enumerable: true, configurable: true });
    } else {
      o[k] = cloneJson(v[k]);
    }
  }
  return o;
}

// Unique ids for accounts, records and their parts: time, a per-page
// counter (two ids made in the same millisecond can never meet) and 64 bits
// from the browser's secure random source (Math.random only where there is
// none). Same alphabet as before ('t' + base36), so every id validator holds.
var uidSeq = 0;
function uid() {
  var rnd = '';
  try {
    var c = (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') ? crypto : null;
    if (c) {
      var a = new Uint32Array(2);
      c.getRandomValues(a);
      rnd = a[0].toString(36) + a[1].toString(36);
    }
  } catch (e) { rnd = ''; }
  if (!rnd || rnd === '00') rnd = Math.floor(Math.random() * 0xffffffff).toString(36) + Math.floor(Math.random() * 0xffffffff).toString(36);
  uidSeq = (uidSeq + 1) % 1679616; // 36^4
  return 't' + Date.now().toString(36) + uidSeq.toString(36) + rnd;
}
