'use strict';
// Character counter for capped text fields, in the style of a post composer:
// a ring fills as the text grows; near the cap it enlarges and shows how many
// characters are left, amber first, red once the cap is reached.
// The counter also enforces the cap: maxlength alone is not enough, because
// phone keyboards that compose words (predictions, autocorrect) and script
// writes bypass it, which let the text run past a counter showing 0.

var CHAR_COUNTER_WARN = 20;

// Wires a counter to `input` (an input or textarea with a hard cap of `max`)
// and returns { el, update }. The caller places `el`; it keeps a fixed box,
// so the layout never shifts while typing.
function attachCharCounter(input, max) {
  var cap = Math.max(1, Number(max) || 1);
  var box = document.createElement('span');
  box.className = 'char-counter';
  box.setAttribute('data-char-counter', '1');
  var bar = null;
  if (typeof document.createElementNS === 'function') {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'char-counter-ring');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var track = document.createElementNS(NS, 'circle');
    track.setAttribute('class', 'char-counter-track');
    track.setAttribute('cx', '10');
    track.setAttribute('cy', '10');
    track.setAttribute('r', '8.5');
    bar = document.createElementNS(NS, 'circle');
    bar.setAttribute('class', 'char-counter-bar');
    bar.setAttribute('cx', '10');
    bar.setAttribute('cy', '10');
    bar.setAttribute('r', '8.5');
    bar.setAttribute('pathLength', '100');
    bar.setAttribute('stroke-dasharray', '100');
    bar.setAttribute('transform', 'rotate(-90 10 10)');
    svg.appendChild(track);
    svg.appendChild(bar);
    box.appendChild(svg);
  }
  var num = document.createElement('span');
  num.className = 'char-counter-num';
  num.setAttribute('aria-hidden', 'true');
  box.appendChild(num);
  // Screen readers hear the count only once it matters (near the cap).
  var live = document.createElement('span');
  live.className = 'char-counter-sr';
  live.setAttribute('aria-live', 'polite');
  box.appendChild(live);

  // Drops whatever runs past the cap at the caret (what was just entered),
  // keeping the text after it. Never splits a surrogate pair: an emoji that
  // does not fit is dropped whole.
  function clamp() {
    var v = String(input.value == null ? '' : input.value);
    var over = v.length - cap;
    if (over <= 0) return;
    var end = typeof input.selectionEnd === 'number' ? input.selectionEnd : v.length;
    if (end < over || end > v.length) end = v.length;
    var start = end - over;
    var c = v.charCodeAt(start - 1);
    if (start > 0 && c >= 0xD800 && c <= 0xDBFF) start--;
    input.value = v.slice(0, start) + v.slice(end);
    try { input.setSelectionRange(start, start); } catch (e) { /* ignore */ }
  }

  // Mid-composition the IME owns the text; rewriting it there breaks the
  // keyboard, so the cap is applied as soon as the word is committed.
  var composing = false;
  input.addEventListener('compositionstart', function () { composing = true; });
  input.addEventListener('compositionend', function () { composing = false; clamp(); update(); });

  function update() {
    if (!composing) clamp();
    var len = String(input.value == null ? '' : input.value).length;
    var left = cap - len;
    var state = left <= 0 ? 'full' : (left <= CHAR_COUNTER_WARN ? 'warn' : 'ok');
    box.setAttribute('data-state', state);
    box.title = Math.max(0, left) + ' of ' + cap + ' characters left';
    if (bar) bar.setAttribute('stroke-dashoffset', String(100 - Math.min(100, (len / cap) * 100)));
    num.textContent = state === 'ok' ? '' : String(Math.max(0, left));
    live.textContent = state === 'ok' ? '' : Math.max(0, left) + ' characters left';
  }
  input.addEventListener('input', update);
  update();
  return { el: box, update: update };
}
