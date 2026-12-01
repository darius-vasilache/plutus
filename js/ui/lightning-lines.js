'use strict';
// Line editors of the Lightning channel record (js/ui/lightning-form.js):
// one row per account or wallet taking part in a channel event.
//   Funding lines (open, splice in): on-chain account -> its Lightning
//     wallet, amount, and (manual split) its own fees.
//   Splice-out lines: a wallet owning a share -> an on-chain account or
//     someone outside, amount, (manual split) its fee.
//   Close lines: one per owning wallet: what left Lightning, what arrived
//     on-chain, where.
//   Node lines (routing income / rebalancing fee): one per owning wallet.
// Each editor keeps "split automatically" (fees / amounts follow the shares,
// the per-row fields are computed) or "edit split" (the rows are typed and
// the total is their sum). The DOM is the source of truth; readers return
// the shapes js/data/lightning-channels.js takes.

// Manual split per editor: open, splice, close, node.
var lnSplitManual = { close: false, node: false };

function lnEl(tag, cls, attrs) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
  return e;
}

function lnRowInput(cls, ph, mode, label) {
  var i = lnEl('input', cls, { autocomplete: 'off', spellcheck: 'false', placeholder: ph, 'aria-label': label });
  if (mode) i.setAttribute('inputmode', mode);
  return i;
}

function lnRowSelect(cls, label, items, value) {
  var s = lnEl('select', cls, { 'aria-label': label });
  items.forEach(function (it) { s.appendChild(lnOpt(it[0], it[1])); });
  if (value !== undefined && items.some(function (it) { return it[0] === value; })) s.value = value;
  return s;
}

function lnRows(containerId) {
  var c = document.getElementById(containerId);
  return c ? Array.prototype.slice.call(c.querySelectorAll('[data-ln-line]')) : [];
}

function lnRowVal(row, cls) {
  var el = row.querySelector('.' + cls);
  return el ? String(el.value || '').trim() : '';
}

function lnRowSet(row, cls, v) {
  var el = row.querySelector('.' + cls);
  if (el) el.value = v === undefined || v === null ? '' : String(v);
}

function lnFeeTag(text) {
  var t = lnEl('span', 'ln-line-into');
  t.textContent = text;
  return t;
}

function lnMsatText(msat) {
  return btcToSatsText(exactNumOrStr(msat < 0n ? -msat : msat, LIGHTNING_DECIMALS));
}

// --- Funding lines (open, splice in) ---

// Wallet choices for an account's line: its own-node wallets (not archived),
// the wallet already picked (an edit of an older pairing), and a new one.
function lnWalletChoices(st, accountId, keepId) {
  var items = lightningWalletsOf(st, accountId).filter(function (w) {
    return !w.lightning.custodial && lightningWalletStatus(w) !== 'archived';
  }).map(function (w) { return [w.id, w.name]; });
  if (keepId && !items.some(function (it) { return it[0] === keepId; })) {
    var k = accountById(st, keepId);
    if (k && isLightningAccount(k)) {
      var owner = accountById(st, k.lightning.parentId);
      items.push([k.id, k.name + (owner ? ' (in ' + owner.name + ')' : '')]);
    }
  }
  items.push(['__new', '+ New wallet']);
  return items;
}

// Default wallet of an account's line: its wallet already sharing the
// channel, else its first own-node wallet, else a new one.
function lnDefaultWallet(st, accountId, channelId) {
  if (channelId) {
    var found = lightningFindChannel(st, channelId);
    if (found) {
      var ids = lightningChannelWalletIds(st, found.wallet.id, channelId);
      for (var i = 0; i < ids.length; i++) {
        var w = accountById(st, ids[i]);
        if (w && w.lightning.parentId === accountId) return w.id;
      }
    }
  }
  var own = lnWalletChoices(st, accountId, null);
  return own.length > 1 ? own[0][0] : '__new';
}

function lnSyncFundingRow(st, row, channelId) {
  var acc = lnRowVal(row, 'ln-line-acc');
  var sel = row.querySelector('.ln-line-wallet');
  if (sel && sel.getAttribute('data-for') !== acc) {
    var keep = sel.getAttribute('data-keep') || '';
    var items = lnWalletChoices(st, acc, keep);
    sel.innerHTML = '';
    items.forEach(function (it) { sel.appendChild(lnOpt(it[0], it[1])); });
    var want = keep && items.some(function (it) { return it[0] === keep; }) ? keep : lnDefaultWallet(st, acc, channelId);
    sel.value = want;
    sel.setAttribute('data-for', acc);
  }
  var name = row.querySelector('.ln-line-name');
  if (name) name.hidden = !sel || sel.value !== '__new';
}

// One funding row. line: { accountId, walletId?, amountSats?, feeSats?, lnFeeSats? }
function lnAddFundingRow(containerId, line, opts) {
  var c = document.getElementById(containerId);
  if (!c) return null;
  opts = opts || {};
  var st = peekState();
  var row = lnEl('div', 'ln-line', { 'data-ln-line': '1' });
  if (line.typed) row.setAttribute('data-typed', '1');
  var main = lnEl('div', 'ln-line-main');
  var accs = lnOnchainAccounts(st).map(function (a) { return [a.id, a.name]; });
  var accSel = lnRowSelect('ln-line-acc', 'Funded from', accs, line.accountId);
  main.appendChild(accSel);
  var amt = lnRowInput('ln-line-amt', 'sats', 'numeric', 'Amount (sats)');
  amt.value = line.amountSats || '';
  main.appendChild(amt);
  var del = lnEl('button', 'quiet ln-line-del', { type: 'button', 'aria-label': 'Remove this account', title: 'Remove' });
  del.textContent = '×';
  main.appendChild(del);
  row.appendChild(main);
  var sub = lnEl('div', 'ln-line-sub');
  var into = lnEl('span', 'ln-line-into');
  into.textContent = 'into';
  sub.appendChild(into);
  var wSel = lnRowSelect('ln-line-wallet', 'Into Lightning wallet', []);
  if (line.walletId) wSel.setAttribute('data-keep', line.walletId);
  sub.appendChild(wSel);
  var nm = lnRowInput('ln-line-name', 'New wallet name (optional)', '', 'New wallet name');
  sub.appendChild(nm);
  row.appendChild(sub);
  var fees = lnEl('div', 'ln-line-fees');
  fees.appendChild(lnFeeTag('fee'));
  var fee = lnRowInput('ln-line-fee', 'sats', 'numeric', 'On-chain fee (sats)');
  fee.value = line.feeSats || '';
  fees.appendChild(fee);
  if (!opts.noLnFee) {
    fees.appendChild(lnFeeTag('LN fee'));
    var lf = lnRowInput('ln-line-lnfee', 'sats', 'decimal', 'Fees taken in Lightning (sats)');
    lf.value = line.lnFeeSats || '';
    fees.appendChild(lf);
  }
  row.appendChild(fees);
  c.appendChild(row);
  lnSyncFundingRow(st, row, opts.channelId);
  accSel.addEventListener('change', function () { wSel.removeAttribute('data-keep'); wSel.removeAttribute('data-for'); lnSyncFundingRow(peekState(), row, opts.channelId); lnLinesChanged(); });
  wSel.addEventListener('change', function () { lnSyncFundingRow(peekState(), row, opts.channelId); });
  // A typed amount stays put while the other lines fill around it; clearing
  // it hands the line back to the automatic fill.
  amt.addEventListener('input', function () {
    if (String(amt.value || '').trim() !== '') row.setAttribute('data-typed', '1');
    else row.removeAttribute('data-typed');
  });
  [amt, fee, row.querySelector('.ln-line-lnfee')].forEach(function (el) { if (el) el.addEventListener('input', lnLinesChanged); });
  del.addEventListener('click', function () { row.parentNode.removeChild(row); lnLinesChanged(); });
  return row;
}

// The next account to offer when a line is added: the first not used yet.
function lnNextAccount(containerId) {
  var used = dict();
  lnRows(containerId).forEach(function (r) { used[lnRowVal(r, 'ln-line-acc')] = true; });
  var accs = lnOnchainAccounts(peekState());
  for (var i = 0; i < accs.length; i++) if (!used[accs[i].id]) return accs[i].id;
  return accs.length ? accs[0].id : '';
}

function lnReadFundingLines(containerId) {
  return lnRows(containerId).map(function (r) {
    var w = lnRowVal(r, 'ln-line-wallet');
    var out = { accountId: lnRowVal(r, 'ln-line-acc'), amountSats: lnRowVal(r, 'ln-line-amt') };
    if (w && w !== '__new') out.walletId = w;
    else out.newWalletName = lnRowVal(r, 'ln-line-name');
    var f = lnRowVal(r, 'ln-line-fee');
    if (f) out.feeSats = f;
    var lf = lnRowVal(r, 'ln-line-lnfee');
    if (lf) out.lnFeeSats = lf;
    return out;
  });
}

// --- Splice-out lines ---

function lnAddOutRow(containerId, line, owners) {
  var c = document.getElementById(containerId);
  if (!c) return null;
  var st = peekState();
  var row = lnEl('div', 'ln-line', { 'data-ln-line': '1' });
  var main = lnEl('div', 'ln-line-main');
  main.appendChild(lnRowSelect('ln-line-wallet', 'From Lightning wallet', owners.map(function (id) {
    var w = accountById(st, id);
    return [id, w ? w.name : id];
  }), line.walletId));
  var amt = lnRowInput('ln-line-amt', 'sats', 'numeric', 'Amount (sats)');
  amt.value = line.amountSats || '';
  main.appendChild(amt);
  var del = lnEl('button', 'quiet ln-line-del', { type: 'button', 'aria-label': 'Remove this wallet', title: 'Remove' });
  del.textContent = '×';
  main.appendChild(del);
  row.appendChild(main);
  var sub = lnEl('div', 'ln-line-sub');
  var to = lnEl('span', 'ln-line-into');
  to.textContent = 'to';
  sub.appendChild(to);
  sub.appendChild(lnRowSelect('ln-line-dest', 'Arrives in', [['', 'Someone outside']].concat(lnOnchainAccounts(st).map(function (a) { return [a.id, a.name]; })), line.accountId === undefined ? undefined : line.accountId));
  row.appendChild(sub);
  var fees = lnEl('div', 'ln-line-fees');
  fees.appendChild(lnFeeTag('fee'));
  var fee = lnRowInput('ln-line-fee', 'sats', 'numeric', 'On-chain fee (sats)');
  fee.value = line.feeSats || '';
  fees.appendChild(fee);
  row.appendChild(fees);
  c.appendChild(row);
  Array.prototype.forEach.call(row.querySelectorAll('input, select'), function (el) {
    el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', lnLinesChanged);
  });
  del.addEventListener('click', function () { row.parentNode.removeChild(row); lnLinesChanged(); });
  return row;
}

function lnReadOutLines(containerId) {
  return lnRows(containerId).map(function (r) {
    var out = { walletId: lnRowVal(r, 'ln-line-wallet'), accountId: lnRowVal(r, 'ln-line-dest'), amountSats: lnRowVal(r, 'ln-line-amt') };
    var f = lnRowVal(r, 'ln-line-fee');
    if (f) out.feeSats = f;
    return out;
  });
}

// --- Fee split of funding / splice-out lines ---

// Who pays the on-chain (and Lightning) fee of an open or splice:
// 'first' (the account the event is recorded from, the first line),
// 'share' (split by each line's amount) or 'manual' (typed per line).
function lnFeeMode(selectId) {
  var v = uiVal(selectId, 'first');
  return v === 'share' || v === 'manual' ? v : 'first';
}

// The per-row fee fields show what each line pays (read only unless the
// fee is typed per line); typed per line, the totals show their sums.
function lnSyncFeeSplit(mode, containerId, totals) {
  var rows = lnRows(containerId);
  var manual = mode === 'manual';
  var many = rows.length > 1;
  rows.forEach(function (r) {
    var fees = r.querySelector('.ln-line-fees');
    if (fees) fees.hidden = !many;
    var del = r.querySelector('.ln-line-del');
    if (del) del.hidden = !many;
    Array.prototype.forEach.call(r.querySelectorAll('.ln-line-fee, .ln-line-lnfee'), function (el) { el.readOnly = !manual; el.tabIndex = manual ? 0 : -1; });
  });
  totals.forEach(function (t) {
    var tot = document.getElementById(t.id);
    if (tot) { tot.readOnly = manual && many; tot.tabIndex = manual && many ? -1 : 0; }
    if (!many) return;
    if (manual) {
      var sum = 0n, ok = true;
      rows.forEach(function (r) {
        var v = lnSatsMsat(lnRowVal(r, t.cls), true);
        if (v === null) ok = false; else sum += v;
      });
      if (ok) uiSetVal(t.id, sum ? lnMsatText(sum) : '');
      return;
    }
    var total = lnSatsMsat(lnVal(t.id), true);
    if (total === null) return;
    var parts;
    if (mode === 'first') {
      parts = rows.map(function (r, i) { return i === 0 ? total : 0n; });
    } else {
      var amts = rows.map(function (r) { var a = lnSatsMsat(lnRowVal(r, 'ln-line-amt'), true); return a === null ? 0n : a; });
      parts = lightningSplit(total, amts, t.unit === 1000n ? 1000n : lnUnitFor(total));
    }
    rows.forEach(function (r, i) { lnRowSet(r, t.cls, parts[i] ? lnMsatText(parts[i]) : ''); });
  });
}

// --- Filling funding lines from the transaction's amount ---

// With the event's amount typed (what went into the channel), the lines
// fill themselves: rows whose amount the owner typed keep it; the others
// take, in order, as much as their account can put in on the date (after
// the on-chain fee it pays), and accounts are added until the amount is
// covered. Returns { total, sum, missing } (msat) for the check line, or
// null when no amount is typed.
// opts: { totalId, feeId, modeId, date, skip (records left out: the event
//   being edited), channelId, noLnFee }
function lnAutoFill(containerId, opts) {
  var total = lnSatsMsat(lnVal(opts.totalId), true);
  if (total === null || total <= 0n) return null;
  total -= total % 1000n;
  var fee = lnSatsMsat(lnVal(opts.feeId), true) || 0n;
  var mode = lnFeeMode(opts.modeId);
  var st = peekState();
  var avail = function (accId) { return lightningAvailableAt(st.trades, accId, opts.date, opts.skip); };
  var rows = lnRows(containerId);
  function amountOf(r) { var a = lnSatsMsat(lnRowVal(r, 'ln-line-amt'), true); return a === null ? 0n : a; }
  function whole(m) { return m > 0n ? m - (m % 1000n) : 0n; }
  // What a row's account can put in, given the fee it pays.
  function capacity(r, i) {
    var have = avail(lnRowVal(r, 'ln-line-acc'));
    if (mode === 'first') return whole(i === 0 ? have - fee : have);
    if (mode === 'manual') return whole(have - (lnSatsMsat(lnRowVal(r, 'ln-line-fee'), true) || 0n));
    // Split by parts: amount * (1 + fee / total) must fit, plus a sat per
    // line for the rounding rest.
    return whole(have * total / (total + fee) - BigInt(rows.length) * 1000n);
  }
  var typed = 0n;
  rows.forEach(function (r) { if (r.getAttribute('data-typed') === '1') typed += amountOf(r); });
  var left = total - typed;
  rows.forEach(function (r, i) {
    if (r.getAttribute('data-typed') === '1') return;
    var put = left > 0n ? capacity(r, i) : 0n;
    if (put > left) put = left;
    if (put < 0n) put = 0n;
    lnRowSet(r, 'ln-line-amt', put ? lnMsatText(put) : '');
    left -= put;
  });
  // More accounts until the amount is covered (each with sats to give).
  var guard = 0;
  while (left > 0n && guard++ < LN_MAX_LINES) {
    var used = dict();
    lnRows(containerId).forEach(function (r) { used[lnRowVal(r, 'ln-line-acc')] = true; });
    var next = lnOnchainAccounts(st).filter(function (a) { return !used[a.id] && avail(a.id) > 0n; })[0];
    if (!next) break;
    var row = lnAddFundingRow(containerId, { accountId: next.id }, { noLnFee: opts.noLnFee, channelId: opts.channelId });
    var all = lnRows(containerId);
    var put2 = capacity(row, all.length - 1);
    if (put2 > left) put2 = left;
    if (put2 <= 0n) { row.parentNode.removeChild(row); break; }
    lnRowSet(row, 'ln-line-amt', lnMsatText(put2));
    left -= put2;
  }
  // Rows the amount no longer needs go (never a typed one; the first only
  // when other rows carry the amount: then the next one is first and pays
  // the fee, so the lines fill once more).
  var dropFirst = false;
  lnRows(containerId).forEach(function (r, i) {
    if (r.getAttribute('data-typed') === '1' || amountOf(r) !== 0n) return;
    if (i > 0) r.parentNode.removeChild(r);
    else if (lnRows(containerId).length > 1) dropFirst = true;
  });
  if (dropFirst && !opts.refilled) {
    var first = lnRows(containerId)[0];
    first.parentNode.removeChild(first);
    return lnAutoFill(containerId, Object.assign({}, opts, { refilled: true }));
  }
  var sum = 0n;
  lnRows(containerId).forEach(function (r) { sum += amountOf(r); });
  return { total: total, sum: sum, missing: total - sum };
}

// --- Close lines (one per owning wallet) ---

function lnBuildCloseRows(containerId, st, channelId, values) {
  var c = document.getElementById(containerId);
  if (!c) return;
  c.innerHTML = '';
  var found = lightningFindChannel(st, channelId);
  if (!found) return;
  var owners = lightningChannelWalletIds(st, found.wallet.id, channelId);
  var accs = lnOnchainAccounts(st).map(function (a) { return [a.id, a.name]; });
  owners.forEach(function (id) {
    var w = accountById(st, id);
    var v = (values && values[id]) || {};
    var row = lnEl('div', 'ln-line ln-line-close', { 'data-ln-line': '1', 'data-wallet': id });
    var head = lnEl('div', 'ln-line-main');
    var name = lnEl('span', 'ln-line-name-text');
    name.textContent = w ? w.name : id;
    head.appendChild(name);
    row.appendChild(head);
    var sub = lnEl('div', 'ln-line-fees');
    var lv = lnRowInput('ln-line-leaves', 'sats', 'decimal', 'Leaves Lightning (sats) · ' + (w ? w.name : ''));
    lv.value = v.leavesSats || '';
    var ar = lnRowInput('ln-line-arrives', 'sats', 'numeric', 'Arrives on-chain (sats) · ' + (w ? w.name : ''));
    ar.value = v.arrivesSats || '';
    sub.appendChild(lnFeeTag('left'));
    sub.appendChild(lv);
    sub.appendChild(lnFeeTag('back'));
    sub.appendChild(ar);
    row.appendChild(sub);
    var dest = lnEl('div', 'ln-line-sub');
    dest.appendChild(lnFeeTag('to'));
    dest.appendChild(lnRowSelect('ln-line-dest', 'Arrives in · ' + (w ? w.name : ''), accs, v.destId || (w && w.lightning ? w.lightning.parentId : '')));
    row.appendChild(dest);
    c.appendChild(row);
    [lv, ar].forEach(function (el) { el.addEventListener('input', lnLinesChanged); });
  });
}

function lnReadCloseLines(containerId) {
  return lnRows(containerId).map(function (r) {
    return { walletId: r.getAttribute('data-wallet'), leavesSats: lnRowVal(r, 'ln-line-leaves'), arrivesSats: lnRowVal(r, 'ln-line-arrives'), destId: lnRowVal(r, 'ln-line-dest') };
  });
}

// Automatic: rows follow the totals by share. Manual: totals are the sums.
function lnSyncCloseSplit(st, containerId, channelId, date) {
  var rows = lnRows(containerId);
  var manual = !!lnSplitManual.close;
  rows.forEach(function (r) {
    Array.prototype.forEach.call(r.querySelectorAll('.ln-line-leaves, .ln-line-arrives'), function (el) { el.readOnly = !manual; el.tabIndex = manual ? 0 : -1; });
  });
  ['ln-cl-leaves', 'ln-cl-arrives'].forEach(function (id) { var el = document.getElementById(id); if (el) { el.readOnly = manual; el.tabIndex = manual ? -1 : 0; } });
  if (manual) {
    var sl = 0n, sa = 0n, ok = true;
    rows.forEach(function (r) {
      var l = lnSatsMsat(lnRowVal(r, 'ln-line-leaves'), true);
      var a = lnSatsMsat(lnRowVal(r, 'ln-line-arrives'), true);
      if (l === null || a === null) ok = false; else { sl += l; sa += a; }
    });
    if (ok) { uiSetVal('ln-cl-leaves', sl ? lnMsatText(sl) : ''); uiSetVal('ln-cl-arrives', sa ? lnMsatText(sa) : ''); }
  } else {
    var leaves = lnSatsMsat(lnVal('ln-cl-leaves'), true);
    var arrives = lnSatsMsat(lnVal('ln-cl-arrives'), true);
    if (leaves === null || arrives === null) return;
    var defs = lightningCloseDefaults(st, channelId, date || todayStr(), leaves, arrives - (arrives % 1000n));
    var byId = dict();
    defs.forEach(function (d) { byId[d.walletId] = d; });
    rows.forEach(function (r) {
      var d = byId[r.getAttribute('data-wallet')];
      if (!d) return;
      lnRowSet(r, 'ln-line-leaves', d.leaves ? lnMsatText(d.leaves) : '');
      lnRowSet(r, 'ln-line-arrives', d.arrives ? lnMsatText(d.arrives) : '');
    });
  }
  var btn = document.querySelector('[data-ln-split="close"]');
  if (btn) {
    btn.textContent = manual ? 'Split automatically' : 'Edit split';
    btn.setAttribute('aria-pressed', manual ? 'true' : 'false');
  }
}

// --- Node lines (routing income / rebalancing fee) ---

function lnBuildNodeRows(containerId, st, walletIds, values) {
  var c = document.getElementById(containerId);
  if (!c) return;
  var keep = dict();
  lnRows(containerId).forEach(function (r) { keep[r.getAttribute('data-wallet')] = lnRowVal(r, 'ln-line-amt'); });
  c.innerHTML = '';
  walletIds.forEach(function (id) {
    var w = accountById(st, id);
    var row = lnEl('div', 'ln-line ln-line-node', { 'data-ln-line': '1', 'data-wallet': id });
    var main = lnEl('div', 'ln-line-main');
    var name = lnEl('span', 'ln-line-name-text');
    var owner = w && w.lightning ? accountById(st, w.lightning.parentId) : null;
    name.textContent = (w ? w.name : id) + (owner ? ' · ' + owner.name : '');
    main.appendChild(name);
    var amt = lnRowInput('ln-line-amt', 'sats', 'decimal', 'Share (sats) · ' + (w ? w.name : ''));
    amt.value = values && values[id] !== undefined ? values[id] : (keep[id] || '');
    main.appendChild(amt);
    row.appendChild(main);
    c.appendChild(row);
    amt.addEventListener('input', lnLinesChanged);
  });
}

function lnReadNodeLines(containerId) {
  return lnRows(containerId).map(function (r) {
    return { walletId: r.getAttribute('data-wallet'), amountSats: lnRowVal(r, 'ln-line-amt') };
  });
}

function lnSyncNodeSplit(st, containerId, node, date) {
  var rows = lnRows(containerId);
  var manual = !!lnSplitManual.node;
  rows.forEach(function (r) {
    var el = r.querySelector('.ln-line-amt');
    if (el) { el.readOnly = !manual; el.tabIndex = manual ? 0 : -1; }
  });
  var tot = document.getElementById('ln-nd-total');
  if (tot) { tot.readOnly = manual; tot.tabIndex = manual ? -1 : 0; }
  if (manual) {
    var sum = 0n, ok = true;
    rows.forEach(function (r) { var v = lnSatsMsat(lnRowVal(r, 'ln-line-amt'), true); if (v === null) ok = false; else sum += v; });
    if (ok) uiSetVal('ln-nd-total', sum ? lnMsatText(sum) : '');
  } else {
    var total = lnSatsMsat(lnVal('ln-nd-total'), true);
    if (total === null) return;
    var byId = dict();
    lightningNodeDefaults(st, node, date || todayStr(), total).forEach(function (d) { byId[d.walletId] = d.amount; });
    rows.forEach(function (r) {
      var v = byId[r.getAttribute('data-wallet')];
      lnRowSet(r, 'ln-line-amt', v ? lnMsatText(v) : '');
    });
  }
  var btn = document.querySelector('[data-ln-split="node"]');
  if (btn) {
    btn.hidden = rows.length < 2;
    btn.textContent = manual ? 'Split automatically' : 'Edit split';
    btn.setAttribute('aria-pressed', manual ? 'true' : 'false');
  }
}
