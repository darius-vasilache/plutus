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
var lnSplitManual = { open: false, splice: false, close: false, node: false };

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
  accSel.addEventListener('change', function () { wSel.removeAttribute('data-keep'); lnSyncFundingRow(peekState(), row, opts.channelId); lnLinesChanged(); });
  wSel.addEventListener('change', function () { lnSyncFundingRow(peekState(), row, opts.channelId); });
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

// In automatic mode the per-row fee fields show the computed split (read
// only); in manual mode they are typed and the total shows their sum.
function lnSyncFeeSplit(key, containerId, totals) {
  var rows = lnRows(containerId);
  var manual = !!lnSplitManual[key];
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
    } else {
      var total = lnSatsMsat(lnVal(t.id), true);
      var amts = rows.map(function (r) { var a = lnSatsMsat(lnRowVal(r, 'ln-line-amt'), true); return a === null ? 0n : a; });
      if (total === null) return;
      var parts = lightningSplit(total, amts, t.unit === 1000n ? 1000n : lnUnitFor(total));
      rows.forEach(function (r, i) { lnRowSet(r, t.cls, parts[i] ? lnMsatText(parts[i]) : ''); });
    }
  });
  var btn = document.querySelector('[data-ln-split="' + key + '"]');
  if (btn) {
    btn.hidden = !many;
    btn.textContent = manual ? 'Split automatically' : 'Edit split';
    btn.setAttribute('aria-pressed', manual ? 'true' : 'false');
  }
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
