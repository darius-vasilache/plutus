'use strict';
// Phone dock + picked-count tab as ONE glass surface. The dock's glass
// (translucent, blurred) changes colour with whatever scrolls beneath it, so
// a separately painted tab can never match it: any second layer shows a
// seam where the two meet. Instead the dock's glass and border move onto a
// single surface inside the dock (.dock-surface), clipped to the outline of
// the pill plus the tab rising from its top edge (concave flares into the
// pill, rounded top corners), with the border drawn as one SVG stroke along
// that same outline. When nothing is picked the outline is the plain pill.
// The tab's height and width animate here; the count text slides with it
// (#select-tab, css/shell.css). Floating dock only (< 1024px, phones and
// tablets); the desktop side rail shows the count as a separate pill.

var DOCK_TAB_FLARE = 12;   // concave flare radius where the tab meets the pill
var DOCK_TAB_CORNER = 14;  // tab's top corner radius
var DOCK_TAB_MS = 340;
var dockShape = null;

function dockShapeInit() {
  try {
    if (dockShape || typeof document === 'undefined' || typeof window === 'undefined') return;
    var dock = document.getElementById('dock');
    if (!dock || typeof document.createElementNS !== 'function') return;
    var ns = 'http://www.w3.org/2000/svg';
    var surface = document.createElement('div');
    surface.className = 'dock-surface';
    surface.setAttribute('aria-hidden', 'true');
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'dock-outline');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    // Faint outer ring (the dock's shadow ring) and the border line.
    var ring = document.createElementNS(ns, 'path');
    ring.setAttribute('class', 'dock-outline-ring');
    var line = document.createElementNS(ns, 'path');
    line.setAttribute('class', 'dock-outline-line');
    svg.appendChild(ring);
    svg.appendChild(line);
    dock.insertBefore(surface, dock.firstChild);
    dock.insertBefore(svg, surface.nextSibling);
    dockShape = { dock: dock, surface: surface, svg: svg, ring: ring, line: line, h: 0, w: 0, anim: null, key: '' };
    dock.classList.add('has-shape');
    var again = function () { syncDockShape(true); };
    window.addEventListener('resize', again);
    if (typeof ResizeObserver === 'function') {
      var ro = new ResizeObserver(function () { syncDockShape(false); });
      ro.observe(dock);
      var tabIn = document.querySelector('#select-tab .select-tab-in');
      if (tabIn) ro.observe(tabIn);
    }
    syncDockShape(true);
  } catch (e) { dockShape = null; /* the dock keeps its own CSS glass */ }
}

function dockShapeOnPhone() {
  try { return !!(window.matchMedia && window.matchMedia('(max-width: 1023px)').matches); } catch (e) { return false; }
}

// Outline of pill + tab in the surface's own space: the pill is W x H with
// its top edge at y0; the tab (outer width tw, height th above y0) is
// centred. `inset` shrinks the outline uniformly (0.5 centres a 1px stroke
// on the inner pixel row/column, like a CSS border; -0.5 sits just outside).
function dockShapePath(W, H, y0, th, tw, inset) {
  var i = inset;
  var R = H / 2;
  var r = function (n) { return Math.round(n * 100) / 100; };
  var cx = W / 2;
  var top = 'M' + r(R) + ' ' + r(y0 + i);
  if (th >= 1 && tw > 0) {
    var s = Math.min(1, th / (DOCK_TAB_FLARE + DOCK_TAB_CORNER));
    var rf = DOCK_TAB_FLARE * s;
    var rc = DOCK_TAB_CORNER * s;
    var half = Math.min(tw / 2, cx - R - rf);
    var yt = y0 - th;
    var lx = cx - half, rx = cx + half;
    var fr = rf + i;               // flare: centre outside the shape
    var cr = Math.max(0, rc - i);  // corner: centre inside the shape
    top += ' L' + r(lx - rf) + ' ' + r(y0 + i) +
      ' A' + r(fr) + ' ' + r(fr) + ' 0 0 0 ' + r(lx + i) + ' ' + r(y0 - rf) +
      ' L' + r(lx + i) + ' ' + r(yt + rc) +
      ' A' + r(cr) + ' ' + r(cr) + ' 0 0 1 ' + r(lx + rc) + ' ' + r(yt + i) +
      ' L' + r(rx - rc) + ' ' + r(yt + i) +
      ' A' + r(cr) + ' ' + r(cr) + ' 0 0 1 ' + r(rx - i) + ' ' + r(yt + rc) +
      ' L' + r(rx - i) + ' ' + r(y0 - rf) +
      ' A' + r(fr) + ' ' + r(fr) + ' 0 0 0 ' + r(rx + rf) + ' ' + r(y0 + i);
  }
  var pr = Math.max(0, R - i);
  return top +
    ' L' + r(W - R) + ' ' + r(y0 + i) +
    ' A' + r(pr) + ' ' + r(pr) + ' 0 0 1 ' + r(W - R) + ' ' + r(y0 + H - i) +
    ' L' + r(R) + ' ' + r(y0 + H - i) +
    ' A' + r(pr) + ' ' + r(pr) + ' 0 0 1 ' + r(R) + ' ' + r(y0 + i) + ' Z';
}

function dockShapePaint(th, tw) {
  var d = dockShape;
  var W = d.dock.offsetWidth, H = d.dock.offsetHeight;
  if (!(W > 0) || !(H > 0)) return;
  // Room above the pill for the tab; the surface starts that far up.
  var room = Math.ceil(Math.max(d.room || 0, th)) + 2;
  var key = W + ',' + H + ',' + room + ',' + th.toFixed(2) + ',' + tw.toFixed(2);
  if (key === d.key) return;
  d.key = key;
  var box = { left: '-1px', top: (-1 - room) + 'px', width: W + 'px', height: (H + room) + 'px' };
  [d.surface, d.svg].forEach(function (el) {
    el.style.left = box.left; el.style.top = box.top; el.style.width = box.width; el.style.height = box.height;
  });
  d.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + (H + room));
  var clip = "path('" + dockShapePath(W, H, room, th, tw, 0) + "')";
  d.surface.style.clipPath = clip;
  d.surface.style.webkitClipPath = clip;
  d.line.setAttribute('d', dockShapePath(W, H, room, th, tw, 0.5));
  d.ring.setAttribute('d', dockShapePath(W, H, room, th, tw, -0.5));
}

// Target tab size: the count's text box (it sits on the dock's top border,
// so the outline's top runs 1px above the box's top edge) while the count
// shows on a phone; nothing otherwise.
function syncDockShape(instant) {
  try {
    if (!dockShape) return;
    var d = dockShape;
    var tab = document.getElementById('select-tab');
    var tabIn = tab ? tab.querySelector('.select-tab-in') : null;
    var phone = dockShapeOnPhone();
    var on = phone && !!tab && tab.classList.contains('is-on') && !!tabIn;
    var th = 0, tw = d.w;
    if (tabIn && phone) {
      d.room = tabIn.offsetHeight;
      if (on) { th = Math.max(0, tabIn.offsetHeight - 1); tw = tabIn.offsetWidth; }
    }
    if (!phone) { if (d.anim) { cancelAnimationFrame(d.anim); d.anim = null; } d.h = 0; return; }
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { reduce = false; }
    if (!on && d.h === 0) tw = 0;
    if (instant || reduce || typeof requestAnimationFrame !== 'function' || (d.h === th && d.w === tw)) {
      if (d.anim) { cancelAnimationFrame(d.anim); d.anim = null; }
      d.h = th; d.w = tw;
      dockShapePaint(th, tw);
      return;
    }
    if (d.target && d.target.h === th && d.target.w === tw && d.anim) return;
    if (d.anim) cancelAnimationFrame(d.anim);
    // A tab opening from nothing grows at its final width.
    var fromH = d.h, fromW = d.h === 0 ? tw : d.w;
    d.target = { h: th, w: tw };
    var t0 = null;
    var step = function (now) {
      if (t0 === null) t0 = now;
      var p = Math.min(1, (now - t0) / DOCK_TAB_MS);
      var e = 1 - Math.pow(1 - p, 4); // close to the CSS --ease curve
      d.h = fromH + (th - fromH) * e;
      d.w = fromW + (tw - fromW) * e;
      dockShapePaint(d.h, d.w);
      if (p < 1) d.anim = requestAnimationFrame(step);
      else { d.anim = null; d.h = th; d.w = tw; d.target = null; }
    };
    d.anim = requestAnimationFrame(step);
  } catch (e) { /* decorative */ }
}
