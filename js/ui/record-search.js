'use strict';
// Record search: the magnifier left of the Trades Filter button. Closed it is
// a round icon button; opened it slides out into a search field (magnifier
// stays on the field's left) and narrows the account's record list to the
// records whose fields match every typed term: tx id, amounts, dates, type,
// symbols, notes, ledger labels, account names. View-only and in-memory per
// account, like the type filter: nothing is stored or exported.
//
// Typing repaints only the record list (account-detail.js registers the
// repaint), so the field keeps focus and the keyboard stays up. A full
// render() rebuilds the field; captureTradeSearchFocus / syncTradeSearch put
// focus and caret back on the new one.

var tradeSearchByAccount = {}; // accountId -> raw query text
var tradeSearchOpenByAccount = {}; // accountId -> bool (field stays open across renders)
var tradeSearchRepaint = null; // { id, fn } list repaint of the open account
var tradeSearchRefocus = null; // { id, start, end } caret to restore after a rebuild
var tradeSearchTimer = null;
var tradeSearchHayCache = (typeof WeakMap === 'function') ? new WeakMap() : null;
var TRADE_SEARCH_DEBOUNCE_MS = 140;
// Stored keys that are bookkeeping, not something a reader would search for
// (attachment payloads can be large data: URLs; timestamps would make every
// year match every record).
var TRADE_SEARCH_SKIP_KEYS = { id: 1, attachment: 1, fxLock: 1, createdAt: 1, updatedAt: 1, txidDupOk: 1, sourceFeeAuto: 1, swapId: 1 };

function tradeSearchQueryFor(accountId) {
  if (typeof accountId !== 'string' || accountId === '') return '';
  var q = tradeSearchByAccount[accountId];
  return typeof q === 'string' ? q : '';
}

function clearTradeSearchState(accountId) {
  try { delete tradeSearchByAccount[accountId]; } catch (e) { /* ignore */ }
  try { delete tradeSearchOpenByAccount[accountId]; } catch (e) { /* ignore */ }
}

// Terms are whitespace-separated and all must match. Numeric terms also try
// the grouping-free and decimal-comma spellings, and drop a currency sign,
// so "€1,200.50", "1200.5" and "1200,50" all find the same amount.
function tradeSearchTerms(query) {
  var out = [];
  String(query || '').toLowerCase().split(/\s+/).forEach(function (raw) {
    if (!raw) return;
    var variants = [raw];
    var bare = raw.replace(/^[^\d.,+-]+|[^\d.,%]+$/g, '');
    if (bare && /^[+-]?[\d.,]*\d[\d.,]*%?$/.test(bare)) {
      bare = bare.replace(/^\+/, '').replace(/%$/, '');
      if (variants.indexOf(bare) === -1) variants.push(bare);
      var noGroup = bare.replace(/,/g, '');
      if (noGroup && variants.indexOf(noGroup) === -1) variants.push(noGroup);
      if (/^\d+,\d{1,2}$/.test(bare)) {
        var decComma = bare.replace(',', '.');
        if (variants.indexOf(decComma) === -1) variants.push(decComma);
      }
    }
    out.push(variants);
  });
  return out;
}

function tradeSearchNumberForms(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '';
  var forms = [String(n)];
  var abs = Math.abs(n);
  if (abs !== Math.floor(abs)) forms.push(n.toFixed(2));
  try {
    forms.push(n.toLocaleString('en-US', { minimumFractionDigits: abs === Math.floor(abs) ? 0 : 2, maximumFractionDigits: 8 }));
  } catch (e) { /* toLocaleString without Intl options: plain forms only */ }
  return forms.join(' ');
}

function tradeSearchDateForms(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return '';
  var y = m[1], mo = m[2], d = m[3];
  var forms = [d + '/' + mo + '/' + y, d + '.' + mo + '.' + y, d + '-' + mo + '-' + y, mo + '/' + d + '/' + y];
  try { forms.push(fmtDateDmy(s)); } catch (e) { /* ignore */ }
  return forms.join(' ');
}

// Lower-cased text of everything a record shows or stores that a reader may
// type: walked generically so new record fields become searchable without
// touching this file. Cached per record object for the life of a paint.
function tradeSearchHaystack(t, nameById) {
  if (!t || typeof t !== 'object') return '';
  if (tradeSearchHayCache) {
    var hit = tradeSearchHayCache.get(t);
    if (typeof hit === 'string') return hit;
  }
  var parts = [];
  function nameOf(id) {
    if (typeof id !== 'string' || id === '' || typeof nameById !== 'function') return '';
    try { return String(nameById(id) || ''); } catch (e) { return ''; }
  }
  function walk(v, key, depth) {
    if (v === undefined || v === null || depth > 4) return;
    if (key && TRADE_SEARCH_SKIP_KEYS[key]) return;
    if (typeof v === 'number') { parts.push(tradeSearchNumberForms(v)); return; }
    if (typeof v === 'string') {
      if (v.length > 400) return;
      if (key && /accountid$/i.test(key)) { parts.push(nameOf(v)); return; }
      parts.push(v);
      if (key === 'date' || /date$/i.test(key || '')) parts.push(tradeSearchDateForms(v));
      if (/^[+-]?\d+(\.\d+)?$/.test(v.trim())) parts.push(tradeSearchNumberForms(Number(v)));
      return;
    }
    if (Array.isArray(v)) { v.forEach(function (x) { walk(x, key, depth + 1); }); return; }
    if (typeof v === 'object') {
      Object.keys(v).forEach(function (k) { walk(v[k], k, depth + 1); });
    }
  }
  walk(t, '', 0);
  try { parts.push(tradeTypeLabel(tradeUiType(t))); } catch (e) { /* ignore */ }
  try { parts.push(tradeDisplayId(t)); } catch (e) { /* ignore */ }
  var hay = parts.join(' \u0001 ').toLowerCase();
  if (tradeSearchHayCache) {
    try { tradeSearchHayCache.set(t, hay); } catch (e) { /* frozen keys: no cache */ }
  }
  return hay;
}

function filterTradesBySearch(trades, query, nameById) {
  var terms = tradeSearchTerms(query);
  if (!terms.length) return (trades || []).slice();
  return (trades || []).filter(function (t) {
    if (!t) return false;
    var hay = tradeSearchHaystack(t, nameById);
    for (var i = 0; i < terms.length; i++) {
      var any = false;
      for (var j = 0; j < terms[i].length; j++) {
        if (hay.indexOf(terms[i][j]) !== -1) { any = true; break; }
      }
      if (!any) return false;
    }
    return true;
  });
}

function tradeSearchIcon() {
  var ns = 'http://www.w3.org/2000/svg';
  if (typeof document.createElementNS !== 'function') {
    // Minimal DOMs (test shims) without SVG support: a text glyph instead.
    var glyph = document.createElement('span');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = '⌕';
    return glyph;
  }
  var svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  var c = document.createElementNS(ns, 'circle');
  c.setAttribute('cx', '10.5');
  c.setAttribute('cy', '10.5');
  c.setAttribute('r', '6.5');
  var l = document.createElementNS(ns, 'path');
  l.setAttribute('d', 'M15.5 15.5L20.5 20.5');
  [c, l].forEach(function (el) {
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', 'currentColor');
    el.setAttribute('stroke-width', '2');
    el.setAttribute('stroke-linecap', 'round');
    svg.appendChild(el);
  });
  return svg;
}

// The clear button's cross: an SVG drawn on the 24-unit grid's centre, so
// it sits dead-centre in the round button (a "×" text glyph rides the font
// baseline and lands off-centre).
function tradeSearchClearIcon() {
  var ns = 'http://www.w3.org/2000/svg';
  if (typeof document.createElementNS !== 'function') {
    var glyph = document.createElement('span');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = '×';
    return glyph;
  }
  var svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  var p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M6 6L18 18M18 6L6 18');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '2.2');
  p.setAttribute('stroke-linecap', 'round');
  svg.appendChild(p);
  return svg;
}

// Run the open account's list repaint (debounced while typing). Falls back
// to a full render when the list was never registered (should not happen).
function runTradeSearchRepaint(accountId, now) {
  if (tradeSearchTimer) { clearTimeout(tradeSearchTimer); tradeSearchTimer = null; }
  function go() {
    tradeSearchTimer = null;
    try { tradePageByAccount[accountId] = 0; } catch (e) { /* page clamps on paint */ }
    if (tradeSearchRepaint && tradeSearchRepaint.id === accountId && typeof tradeSearchRepaint.fn === 'function') {
      tradeSearchRepaint.fn();
      try { syncInfoDots(); } catch (e) { /* decorative */ }
      try { syncTradeHeadRows(); } catch (e) { /* decorative */ }
    } else {
      render();
    }
  }
  if (now) go();
  else tradeSearchTimer = setTimeout(go, TRADE_SEARCH_DEBOUNCE_MS);
}

function setTradeSearchOpen(wrap, open, animate) {
  if (!wrap) return;
  var id = wrap.getAttribute('data-trade-search') || '';
  tradeSearchOpenByAccount[id] = !!open;
  var btn = wrap.querySelector('.trade-search-btn');
  var input = wrap.querySelector('.trade-search-input');
  if (animate) {
    wrap.classList.add('is-anim');
    setTimeout(function () { try { wrap.classList.remove('is-anim'); } catch (e) { /* ignore */ } }, 420);
  }
  if (open) layoutTradeSearch(wrap);
  wrap.classList.toggle('is-open', !!open);
  if (btn) {
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Close search' : (input && input.value !== '' ? 'Search records (active)' : 'Search records'));
  }
  if (input) input.tabIndex = open ? 0 : -1;
}

function buildTradeSearch(acc) {
  var id = (acc && acc.id) || '';
  var query = tradeSearchQueryFor(id);
  // A field that still filters stays open: the search shows what it is.
  var open = !!tradeSearchOpenByAccount[id] || query !== '';
  var wrap = document.createElement('div');
  wrap.className = 'trade-search' + (open ? ' is-open' : '') + (query !== '' ? ' has-query' : '');
  wrap.setAttribute('data-trade-search', id);
  var box = document.createElement('div');
  box.className = 'trade-search-box';
  box.setAttribute('role', 'search');
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'trade-search-btn';
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.setAttribute('aria-label', open ? 'Close search' : (query !== '' ? 'Search records (active)' : 'Search records'));
  btn.title = 'Search records';
  btn.appendChild(tradeSearchIcon());
  var input = document.createElement('input');
  input.type = 'search';
  input.className = 'trade-search-input';
  input.setAttribute('data-trade-search-input', id);
  input.setAttribute('aria-label', 'Search records by tx id, amount, date or note');
  input.setAttribute('placeholder', 'Search records');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('enterkeyhint', 'search');
  input.setAttribute('maxlength', '200');
  input.value = query;
  input.tabIndex = open ? 0 : -1;
  var clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'trade-search-clear';
  clear.setAttribute('aria-label', 'Clear search');
  clear.title = 'Clear search';
  clear.appendChild(tradeSearchClearIcon());
  clear.hidden = query === '';

  btn.addEventListener('click', function () {
    var isOpen = wrap.classList.contains('is-open');
    if (!isOpen) {
      setTradeSearchOpen(wrap, true, true);
      try { input.focus({ preventScroll: true }); } catch (e) { try { input.focus(); } catch (e2) { /* ignore */ } }
      return;
    }
    // Open: the magnifier closes an empty field, or hands focus back to a
    // field that still filters (closing it would hide an active search).
    if (input.value === '') {
      setTradeSearchOpen(wrap, false, true);
      try { input.blur(); } catch (e) { /* ignore */ }
      return;
    }
    try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  });
  input.addEventListener('input', function () {
    var v = String(input.value || '').slice(0, 200);
    if (v.trim() === '') v = v.trim();
    var before = tradeSearchQueryFor(id);
    if (v === '') { try { delete tradeSearchByAccount[id]; } catch (e) { /* ignore */ } }
    else tradeSearchByAccount[id] = v;
    clear.hidden = v === '';
    wrap.classList.toggle('has-query', v !== '');
    if (before.trim() !== v.trim()) runTradeSearchRepaint(id, false);
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      runTradeSearchRepaint(id, true);
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (input.value !== '') {
      input.value = '';
      try { delete tradeSearchByAccount[id]; } catch (e2) { /* ignore */ }
      clear.hidden = true;
      wrap.classList.remove('has-query');
      runTradeSearchRepaint(id, true);
      return;
    }
    setTradeSearchOpen(wrap, false, true);
    try { btn.focus({ preventScroll: true }); } catch (e3) { /* ignore */ }
  });
  // An empty field folds back into the magnifier once focus leaves the
  // search; a field that still filters stays open.
  wrap.addEventListener('focusout', function () {
    setTimeout(function () {
      try {
        if (!wrap.isConnected) return;
        if (wrap.contains(document.activeElement)) return;
        if (!wrap.classList.contains('is-open')) return;
        if (input.value === '') setTradeSearchOpen(wrap, false, true);
      } catch (e) { /* ignore */ }
    }, 0);
  });
  // Pressing the magnifier or × must not pull focus out of the field first:
  // the blur would fold an empty field (and drop the phone keyboard) before
  // the click lands.
  function keepFieldFocus(e) {
    if (document.activeElement === input && e && typeof e.preventDefault === 'function') e.preventDefault();
  }
  btn.addEventListener('mousedown', keepFieldFocus);
  clear.addEventListener('mousedown', keepFieldFocus);
  clear.addEventListener('click', function () {
    input.value = '';
    try { delete tradeSearchByAccount[id]; } catch (e) { /* ignore */ }
    clear.hidden = true;
    wrap.classList.remove('has-query');
    runTradeSearchRepaint(id, true);
    try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  });

  box.appendChild(btn);
  box.appendChild(input);
  box.appendChild(clear);
  wrap.appendChild(box);
  return wrap;
}

// The open field grows leftwards into the free space of its row, up to a
// cap and never over a control on that row (Select, the selection count,
// Action), anchored at the magnifier slot so Filter / + Ledger / + Record
// never move. When the header stacks the search on its own top row
// (.search-top, see layoutTradeHead) the field can use that whole row; the
// invisible selection slots there only count while selecting. With too
// little room on the left it grows rightwards instead, over the tools.
function layoutTradeSearch(wrap) {
  if (!wrap || !wrap.getBoundingClientRect) return;
  var head = wrap.parentNode;
  if (!head || !head.getBoundingClientRect) return;
  var w = wrap.getBoundingClientRect();
  var h = head.getBoundingClientRect();
  if (!(h.width > 0) || !(w.width > 0)) return;
  var rem = tradeSearchRem();
  var stacked = !!(head.classList && head.classList.contains('search-top'));
  // A row of its own can take a wider field: phones fill the whole row.
  var cap = (stacked ? 24 : 20) * rem;
  var selecting = !!(head.classList && head.classList.contains('is-selecting'));
  // Left bound: the nearest visible control before the slot on the same
  // row (plus a gap), else the header's own left edge.
  var bound = h.left;
  for (var prev = wrap.previousElementSibling; prev; prev = prev.previousElementSibling) {
    if (!prev.getBoundingClientRect) continue;
    // The row break is not a control (stacked, it sits between the rows).
    if (prev.classList && prev.classList.contains('trades-head-break')) continue;
    // Slots kept invisible (the selection count + Action) still count, except
    // on the stacked search row outside selection mode: there the field may
    // cover them, and entering selection mode re-lays it out (full render).
    if (stacked && !selecting && prev.classList && prev.classList.contains('is-idle')) continue;
    var pr = prev.getBoundingClientRect();
    if (!(pr.width > 0) || !(pr.height > 0)) continue;
    if (pr.bottom <= w.top || pr.top >= w.bottom) break; // another row: whole row is free
    bound = pr.right + 0.6 * rem;
    break;
  }
  var leftRoom = w.right - bound;
  var right = leftRoom < 8 * rem;
  var width = right ? Math.min(h.right - w.left, cap) : Math.min(leftRoom, cap);
  wrap.classList.toggle('opens-right', right);
  wrap.style.setProperty('--trade-search-w', Math.max(w.width, Math.floor(width)) + 'px');
}

function tradeSearchRem() {
  var rem = 16;
  try { rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; } catch (e) { rem = 16; }
  return rem;
}

// Header arrangement, decided by measurement after every paint and resize:
// the single row (title, Select, selection slots … search, Filter, + Ledger,
// + Record) stays when it fits on one line AND leaves the field at least
// TRADE_SEARCH_MIN_ROOM_REM to open leftwards. Otherwise (phones, narrow
// windows) the head takes .search-top: the selection slots and the
// magnifier move onto their own top row, right-aligned, where the field can
// open leftwards across the row; title + Select share the row below with
// Filter / + Ledger. The decision reads only fixed-size slots (the closed
// magnifier slot, the always-reserved selection slots), never the search or
// selection state, so no click can flip it.
var TRADE_SEARCH_MIN_ROOM_REM = 12;
function layoutTradeHead(head) {
  if (!head || !head.getBoundingClientRect || !head.classList) return;
  var wrap = head.querySelector('.trade-search');
  if (!wrap || !wrap.getBoundingClientRect) { head.classList.remove('search-top'); return; }
  var was = head.classList.contains('search-top');
  if (was) head.classList.remove('search-top');
  var h = head.getBoundingClientRect();
  var w = wrap.getBoundingClientRect();
  if (!(h.width > 0) || !(w.width > 0)) { if (was) head.classList.add('search-top'); return; }
  var oneRow = true;
  var bound = h.left;
  var kids = head.children;
  for (var i = 0; i < kids.length; i++) {
    var k = kids[i];
    if (k === wrap || !k.getBoundingClientRect) continue;
    var r = k.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) continue;
    if (r.bottom <= w.top || r.top >= w.bottom) { oneRow = false; break; }
    // Controls before the slot bound the field (search comes after them in
    // the DOM, so a left edge before its own is "before").
    if (r.right <= w.left && r.right > bound) bound = r.right;
  }
  var room = w.right - (bound === h.left ? bound : bound + 0.6 * tradeSearchRem());
  var stack = !oneRow || room < TRADE_SEARCH_MIN_ROOM_REM * tradeSearchRem();
  if (stack) head.classList.add('search-top');
}

// Remember a focused search field before account-detail rebuilds the page.
function captureTradeSearchFocus(host, accountId) {
  tradeSearchRefocus = null;
  try {
    var el = document.activeElement;
    if (!el || !host || !host.contains(el) || !el.getAttribute) return;
    if (el.getAttribute('data-trade-search-input') !== accountId) return;
    tradeSearchRefocus = { id: accountId, start: el.selectionStart, end: el.selectionEnd };
  } catch (e) { tradeSearchRefocus = null; }
}

// After every paint: pick the header arrangement, size open fields, and
// give focus + caret back to a field that was focused before the rebuild.
function syncTradeSearch() {
  var heads;
  try { heads = document.querySelectorAll('#account-detail .section-head.trades-head'); } catch (e) { heads = []; }
  for (var h = 0; h < heads.length; h++) layoutTradeHead(heads[h]);
  var wraps;
  try { wraps = document.querySelectorAll('#account-detail .trade-search.is-open'); } catch (e) { return; }
  for (var i = 0; i < wraps.length; i++) layoutTradeSearch(wraps[i]);
  var rf = tradeSearchRefocus;
  tradeSearchRefocus = null;
  if (!rf) return;
  try {
    var input = document.querySelector('#account-detail [data-trade-search-input="' + cssAttrValue(rf.id) + '"]');
    if (!input || document.activeElement === input) return;
    input.focus({ preventScroll: true });
    if (typeof rf.start === 'number' && typeof rf.end === 'number') input.setSelectionRange(rf.start, rf.end);
  } catch (e) { /* ignore */ }
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('resize', function () {
    try { syncTradeSearch(); } catch (e) { /* ignore */ }
  });
}
