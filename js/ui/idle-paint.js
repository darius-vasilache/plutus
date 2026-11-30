'use strict';
// Background repaints wait for the owner.
//
// render() rebuilds the page from stored state, which wipes whatever the
// owner is doing in it at that moment: a text selection, an inline editor
// (rename, label, description) with unsaved text, the open account ···
// menu, an info popover, a press or drag in progress. A user action repaints
// at once (the action is the owner's intent), but work that finishes on its
// own — live price refreshes, FX / historical price fills, sync pulls —
// repaints through paintWhenIdle() instead: right away when the owner is
// idle, otherwise as soon as they are done. Data (prices, rates, state) is
// updated immediately either way; only the repaint waits. Any render() in
// between (e.g. saving the edit) paints everything, so it clears the
// pending paint.

var idlePaintPending = false;
var idlePaintTimer = null;
var idlePaintWired = false;
var idlePointerDown = false;
// Re-check cadence while a paint waits; the events below usually flush first.
var IDLE_PAINT_POLL_MS = 1000;
// After a press ends, wait past the click it produces: a repaint between
// pointerup and click would detach the click's target and lose the click.
var IDLE_PAINT_SETTLE_MS = 150;

// Focus in one of these inside the page means the owner is typing or picking.
function idleIsTextEntry(el) {
  if (!el || !el.tagName) return false;
  var tag = String(el.tagName).toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  if (tag !== 'input') return false;
  var type = String(el.type || 'text').toLowerCase();
  return ['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden'].indexOf(type) === -1;
}

// True while a repaint would destroy something the owner is doing. Dialogs
// and the top bar are not rebuilt by render(), so focus there never blocks
// a paint; a text selection anywhere does (repainting the text under it
// clears it).
function ownerBusyInPage() {
  if (typeof document === 'undefined' || !document) return false;
  var root = null;
  try { root = document.getElementById('main'); } catch (e) { root = null; }
  if (!root) return false;
  if (idlePointerDown) return true;
  try {
    if (root.querySelector('[data-meta-editor], [data-rename-input], details.menu[open], .info-pill[aria-expanded="true"]')) return true;
  } catch (e) { /* ignore */ }
  try {
    var a = document.activeElement;
    if (a && a !== document.body && root.contains(a) && idleIsTextEntry(a)) return true;
  } catch (e) { /* ignore */ }
  try {
    var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
    // A selection inside a form field reports no text here; fields in the
    // page are covered by the focus check above.
    if (sel && sel.rangeCount && !sel.isCollapsed && String(sel).length) return true;
  } catch (e) { /* ignore */ }
  return false;
}

function idlePaintArm(ms) {
  if (idlePaintTimer) { try { clearTimeout(idlePaintTimer); } catch (e) { /* ignore */ } }
  idlePaintTimer = setTimeout(function () {
    idlePaintTimer = null;
    idlePaintCheck();
  }, ms);
  if (idlePaintTimer && typeof idlePaintTimer.unref === 'function') { try { idlePaintTimer.unref(); } catch (e) { /* ignore */ } }
}

function idlePaintCheck() {
  if (!idlePaintPending) return;
  if (ownerBusyInPage()) { idlePaintArm(IDLE_PAINT_POLL_MS); return; }
  idlePaintPending = false;
  try { render(); } catch (e) { /* the next paint retries */ }
}

function idlePaintSoon() {
  if (idlePaintPending) idlePaintArm(IDLE_PAINT_SETTLE_MS);
}

function wireIdlePaint() {
  if (idlePaintWired || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  idlePaintWired = true;
  // Capture phase: handlers that stop propagation cannot hide a press.
  document.addEventListener('pointerdown', function () { idlePointerDown = true; }, true);
  function released() { idlePointerDown = false; idlePaintSoon(); }
  document.addEventListener('pointerup', released, true);
  document.addEventListener('pointercancel', released, true);
  document.addEventListener('selectionchange', idlePaintSoon);
  document.addEventListener('focusout', idlePaintSoon, true);
  document.addEventListener('keyup', idlePaintSoon, true);
  document.addEventListener('click', idlePaintSoon, true);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    // A press released outside the window never reports pointerup here.
    window.addEventListener('blur', released);
  }
}

// Background repaint: paints now when the owner is idle (paintFn, or a full
// render()), otherwise schedules one full render() for when they are done.
// Returns true when it painted.
function paintWhenIdle(paintFn) {
  wireIdlePaint(); // first call is at boot, so presses are tracked from then on
  if (!ownerBusyInPage()) {
    if (typeof paintFn === 'function') paintFn();
    else render();
    return true;
  }
  idlePaintPending = true;
  idlePaintArm(IDLE_PAINT_POLL_MS);
  return false;
}

// render() calls this: a full paint satisfies any pending background paint.
function idlePaintSatisfied() {
  idlePaintPending = false;
  if (idlePaintTimer) { try { clearTimeout(idlePaintTimer); } catch (e) { /* ignore */ } idlePaintTimer = null; }
}
