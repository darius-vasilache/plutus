'use strict';
// Account detail masthead: the identity line under the account name and the
// layout of the figure cards into one panel with a clear hierarchy.
//
// The figures are still built as plain stat cards (statCard, one per
// figure, `.card[data-label] .card-value`) by every account path (assets,
// cash, groups, Lightning). layoutDetailFigures only regroups the finished
// cards by role, so no figure is computed twice and none is lost:
//   primary  — Value (the headline) with the holding under it (the
//              amount speaks for itself: its caption is for screen readers)
//   perf     — Total P&L with the Return pill, Unrealized / Realized /
//              Income as its breakdown
//   market   — the price (live or on the range end), Average entry and
//              the funds held for others
// A card whose label has no role lands in the market strip, never dropped.

var DETAIL_KIND_NAMES = { cash: 'Fiat', crypto: 'Crypto', stock: 'Stock / ETF', commodity: 'Commodity', custom: 'Custom' };

function detailKindName(kind) {
  var k = String(kind || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DETAIL_KIND_NAMES, k) ? DETAIL_KIND_NAMES[k] : '';
}

// Avatar + name + "BTC · Crypto" line. The name element stays the one the
// inline rename replaces (it edits in place inside the title stack).
function detailIdentity(acc, nameEl, extra) {
  var wrap = document.createElement('div');
  wrap.className = 'detail-ident';
  var avatar = document.createElement('span');
  avatar.className = 'acct-avatar detail-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = String(acc.ticker || '?').substring(0, 4).toUpperCase();
  if (acc.color && isValidHexColor(acc.color)) {
    try { avatar.style.color = contrastText(acc.color); } catch (e) { /* ignore */ }
  }
  wrap.appendChild(avatar);
  var stack = document.createElement('div');
  stack.className = 'detail-title';
  stack.appendChild(nameEl);
  var sub = document.createElement('div');
  sub.className = 'detail-sub';
  var bits = [];
  var tick = String(acc.ticker || '').trim().toUpperCase();
  if (tick) bits.push(tick);
  var kn = detailKindName(acc.kind);
  if (kn) bits.push(kn);
  (extra || []).forEach(function (b) { if (b) bits.push(b); });
  bits.forEach(function (b, i) {
    if (i) {
      var dot = document.createElement('span');
      dot.className = 'detail-sub-sep';
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = '·';
      sub.appendChild(dot);
    }
    var s = document.createElement('span');
    s.textContent = b;
    sub.appendChild(s);
  });
  stack.appendChild(sub);
  wrap.appendChild(stack);
  return { el: wrap, sub: sub };
}

function detailFigureRole(label) {
  switch (label) {
    case 'Value': return 'hero';
    case 'Quantity': case 'Total quantity': case 'Balance': case 'Balance (sats)': return 'holding';
    case 'Total P&L': return 'pl';
    case 'Return': return 'return';
    case 'Unrealized': case 'Realized': case 'Income': return 'part';
    case 'Live price': case 'Average entry': case 'Held for others': return 'market';
    default: return 'market'; // Live price / Price on <date>, and anything new
  }
}

// opts.live: the price card quotes a live market (not a past range end).
// opts.main: the display currency (a fiat balance in it is not repeated).
function layoutDetailFigures(stats, opts) {
  if (!stats || !stats.children) return;
  opts = opts || {};
  var cards = [];
  Array.prototype.forEach.call(stats.children, function (c) {
    if (c && c.classList && c.classList.contains('card')) cards.push(c);
  });
  if (!cards.length) return;
  var by = { hero: [], holding: [], pl: [], 'return': [], part: [], market: [] };
  cards.forEach(function (c) {
    var role = detailFigureRole(c.getAttribute('data-label') || '');
    c.classList.add('df-' + role);
    by[role].push(c);
  });
  function group(cls, list) {
    var g = document.createElement('div');
    g.className = cls;
    list.forEach(function (c) { g.appendChild(c); });
    return g;
  }
  // Breakdown figures carry their direction like the totals do.
  by.part.forEach(function (c) {
    if (c.getAttribute('data-label') === 'Income') return;
    var v = c.querySelector('.card-value');
    var cls = v && v.hasAttribute('data-value') ? plClass(v.getAttribute('data-value')) : '';
    if (cls) v.classList.add(cls);
  });
  // A fiat balance in the display currency is the Value itself: show the
  // number once. It stays in the DOM (hidden), so it still reads as data;
  // a balance in another fiat (EUR shown in RON) keeps its own line.
  var mainCode = String(opts.main || '').trim().toUpperCase();
  by.holding.forEach(function (c) {
    if (c.getAttribute('data-label') !== 'Balance' || !mainCode) return;
    var v = c.querySelector('.card-value');
    var txt = v ? String(v.textContent || '').trim() : '';
    if (v && v.hasAttribute('data-value') && txt.slice(-(mainCode.length + 1)) === ' ' + mainCode) {
      c.hidden = true;
      c.classList.add('df-same-currency');
    }
  });
  by.market.forEach(function (c) {
    var label = c.getAttribute('data-label') || '';
    if (label === 'Live price' && opts.live && c.querySelector('.card-value[data-value]')) c.classList.add('df-is-live');
  });
  stats.innerHTML = '';
  stats.classList.remove('cards', 'cards-duo');
  stats.classList.add('detail-figures');
  var hasPerf = by.pl.length + by['return'].length + by.part.length > 0;
  stats.classList.toggle('has-perf', hasPerf);
  var primary = group('df-primary', by.hero.concat(by.holding));
  stats.appendChild(primary);
  if (hasPerf) {
    var perf = document.createElement('div');
    perf.className = 'df-perf';
    perf.appendChild(group('df-pl-row', by.pl.concat(by['return'])));
    if (by.part.length) perf.appendChild(group('df-parts', by.part));
    stats.appendChild(perf);
  }
  if (by.market.length) {
    var market = group('df-tray', by.market);
    market.style.setProperty('--df-market-n', String(by.market.length));
    stats.appendChild(market);
  }
}
