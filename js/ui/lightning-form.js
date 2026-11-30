'use strict';
// Lightning channel record: a record type of on-chain BTC accounts ("Lightning
// channel") inside the record dialog, with three actions — Open, Splice,
// Close. The panel replaces the regular fields while the type is selected;
// saving runs the bookkeeping in js/data/lightning-channels.js. Editing a
// channel's record (or a channel card's buttons) reopens this panel on that
// event. Also: the Lightning section / Channels section buttons and the
// "Add Lightning wallet" menu entry.

var lnFormAction = 'open';
// Account the panel's account pickers were last defaulted for.
var lnDefaultsFor = null;
// Edit context: { action: 'open'|'splice'|'close', channelId, spliceId? } or null.
var lnFormEdit = null;

function lightningChannelEligible(acc) {
  return !!(acc && !isLightningAccount(acc) && String(acc.ticker || '').toUpperCase() === 'BTC' &&
    (!acc.kind || acc.kind === 'crypto'));
}

function lnOpt(value, text) {
  var o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  return o;
}

function lnField(id, label, hint, input) {
  return '<div class="ln-field" id="' + id + '-row"><label for="' + id + '">' + label +
    (hint ? infoPill(hint, id + '-hint') : '') + '</label>' + input + '</div>';
}

function lnInput(id, ph, mode) {
  return '<input id="' + id + '" autocomplete="off" spellcheck="false"' + (mode ? ' inputmode="' + mode + '"' : '') + ' placeholder="' + ph + '">';
}

function buildChannelPanel() {
  if (document.getElementById('t-channel')) return;
  var form = document.getElementById('trade-form');
  if (!form) return;
  ['t-side', 't-account-row'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.classList.add('ch-keep');
  });
  var sideLabel = form.querySelector('label[for="t-side"]');
  if (sideLabel) sideLabel.classList.add('ch-keep');
  var dock = form.querySelector('.t-dock');
  if (dock) dock.classList.add('ch-keep');
  var p = document.createElement('div');
  p.id = 't-channel';
  p.className = 'ch-keep ln-panel';
  p.hidden = true;
  p.innerHTML =
    '<div class="ln-action-toggle" role="radiogroup" aria-label="Channel event">' +
    '<button type="button" role="radio" data-ln-action="open" aria-checked="true">Open</button>' +
    '<button type="button" role="radio" data-ln-action="splice" aria-checked="false">Splice</button>' +
    '<button type="button" role="radio" data-ln-action="close" aria-checked="false">Close</button></div>' +
    '<p class="fld-hint ln-intro" id="ln-intro"></p>' +
    // Splice / close: which channel.
    lnField('ln-channel', 'Channel', 'The channel this event belongs to — only this account’s open channels are listed.', '<select id="ln-channel"></select>') +
    // Open
    '<div data-ln-for="open">' +
    lnField('ln-funder', 'Who funded it', 'Me: sats leave an on-chain account. Peer / LSP: they opened it to you (inbound liquidity) — nothing leaves on-chain. Both: a dual-funded channel.',
      '<select id="ln-funder"><option value="self">Me</option><option value="peer">Peer / LSP</option><option value="dual">Both (dual-funded)</option></select>') +
    lnField('ln-wallet', 'Into Lightning wallet', 'One wallet holds all its channels; its balance is what your Lightning wallet shows.', '<select id="ln-wallet"></select>') +
    lnField('ln-wallet-name', 'New wallet name', '', lnInput('ln-wallet-name', 'e.g. Lightning, Phoenix, my node')) +
    lnField('ln-source', 'Funded from', 'The on-chain BTC account the sats left.', '<select id="ln-source"></select>') +
    lnField('ln-amount', 'Your contribution (sats)', 'What lands in the channel on your side — whole sats.', lnInput('ln-amount', 'e.g. 1000000', 'numeric')) +
    lnField('ln-chainfee', 'On-chain fee (sats)', 'The miner fee of the funding transaction (enter it on one channel of a batch open).', lnInput('ln-chainfee', 'e.g. 1500', 'numeric')) +
    lnField('ln-peeramt', 'Peer’s contribution (sats)', 'What the peer put in — information only, it is not yours.', lnInput('ln-peeramt', 'e.g. 2000000', 'decimal')) +
    lnField('ln-lnfee', 'Fees taken in Lightning (sats, optional)', 'Liquidity / LSP fees or amounts the channel held back, paid from the Lightning balance. Millisats allowed.', lnInput('ln-lnfee', 'e.g. 2500.5', 'decimal')) +
    lnField('ln-peer', 'Peer / LSP (optional)', '', lnInput('ln-peer', 'e.g. ACINQ, a node alias or pubkey')) +
    '</div>' +
    // Splice
    '<div data-ln-for="splice">' +
    lnField('ln-dir', 'Direction', 'Splice in adds on-chain sats to the channel; splice out takes sats out without closing it.',
      '<select id="ln-dir"><option value="in">Splice in (add sats)</option><option value="out">Splice out (take sats out)</option></select>') +
    lnField('ln-sp-account', 'On-chain account', '', '<select id="ln-sp-account"></select>') +
    lnField('ln-sp-payee', 'Paid to (optional)', '', lnInput('ln-sp-payee', 'e.g. an exchange, a person')) +
    lnField('ln-sp-amount', 'Amount (sats)', 'Arriving on the other side — whole sats.', lnInput('ln-sp-amount', 'e.g. 500000', 'numeric')) +
    lnField('ln-sp-fee', 'On-chain fee (sats)', '', lnInput('ln-sp-fee', 'e.g. 700', 'numeric')) +
    '</div>' +
    // Close
    '<div data-ln-for="close">' +
    lnField('ln-cl-kind', 'How it closed', 'Force-closed funds stay time-locked for a while before you can spend them.',
      '<select id="ln-cl-kind"><option value="coop">Cooperative</option><option value="force">Force close</option></select>') +
    lnField('ln-cl-by', 'Closed by', '', '<select id="ln-cl-by"><option value="self">Me</option><option value="peer">The peer</option></select>') +
    lnField('ln-cl-avail', 'Funds available on', 'When the time lock ends (DD/MM/YYYY). Until then they show as pending.', '<input id="ln-cl-avail" type="text" inputmode="numeric" autocomplete="off" placeholder="DD/MM/YYYY" maxlength="10">') +
    lnField('ln-cl-leaves', 'Leaves Lightning (sats)', 'The channel’s balance on your side when it closed. Millisats allowed. Prefilled with the whole wallet when this is its only open channel.', lnInput('ln-cl-leaves', 'e.g. 1398465.433', 'decimal')) +
    lnField('ln-cl-dest', 'Arrives in', '', '<select id="ln-cl-dest"></select>') +
    lnField('ln-cl-arrives', 'Arrives on-chain (sats)', 'What reached the on-chain address — whole sats. 0 when nothing came back.', lnInput('ln-cl-arrives', 'e.g. 1397800', 'numeric')) +
    lnField('ln-cl-cost', 'Close cost (sats)', 'Leaves Lightning − arrives on-chain: the closing fee, the trimmed millisats, anchors and anything in flight.', '<input id="ln-cl-cost" readonly tabindex="-1">') +
    '</div>' +
    // Ids (open / splice: funding; close: closing tx)
    '<div data-ln-ids="1">' +
    lnField('ln-txid', 'Funding transaction id', 'With the output index it identifies the channel, so it is recognized when it closes. Required for an open unless you enter the channel id.', lnInput('ln-txid', '64 hex characters')) +
    lnField('ln-vout', 'Output index (optional)', 'Needed when one transaction opened several channels.', lnInput('ln-vout', 'e.g. 0', 'numeric')) +
    lnField('ln-scid', 'Channel id (optional)', 'The short channel id, block x transaction x output. It exists once the funding confirms — you can add it later.', lnInput('ln-scid', 'e.g. 834567x1234x1')) +
    '</div>' +
    lnField('ln-cl-txid', 'Closing transaction id (optional)', '', lnInput('ln-cl-txid', '64 hex characters')) +
    lnField('ln-date', 'Date', 'Format DD/MM/YYYY.', '<input id="ln-date" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="DD/MM/YYYY" maxlength="10">') +
    lnField('ln-note', 'Note (optional)', '', '<textarea id="ln-note" rows="2" autocomplete="off"></textarea>') +
    '<p class="ln-preview" id="ln-preview" role="status"></p>' +
    '<div class="ln-edit-actions" id="ln-edit-actions" hidden><button type="button" class="quiet danger" id="ln-delete-event">Delete this event</button></div>';
  if (dock) form.insertBefore(p, dock); else form.appendChild(p);
  ['ln-date', 'ln-cl-avail'].forEach(function (id) { var el = document.getElementById(id); if (el && typeof wireDateInput === 'function') wireDateInput(el); });
  Array.prototype.forEach.call(p.querySelectorAll('.ln-action-toggle button'), function (b) {
    b.addEventListener('click', function () {
      if (b.disabled) return;
      lnFormAction = b.getAttribute('data-ln-action');
      syncChannelPanel(true);
    });
  });
  ['ln-funder', 'ln-wallet', 'ln-dir', 'ln-channel', 'ln-cl-kind'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function () { syncChannelPanel(id === 'ln-channel' || id === 'ln-dir'); });
  });
  ['ln-amount', 'ln-chainfee', 'ln-sp-amount', 'ln-sp-fee', 'ln-cl-leaves', 'ln-cl-arrives', 'ln-lnfee', 'ln-peeramt'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', lnPreview);
  });
  var del = document.getElementById('ln-delete-event');
  if (del) del.addEventListener('click', lnDeleteEditedEvent);
}

function lnVal(id) { return String(uiVal(id, '') || '').trim(); }
function lnShow(id, on) { var el = document.getElementById(id); if (el) el.hidden = !on; }

// The account the record is made on (the on-chain parent).
function lnFormAccount(st) {
  return accountById(st || peekState(), uiVal('t-account', ''));
}

// Channels of the form account's wallets (open ones; plus the edited one).
function lnFormChannels(st, acc, includeId) {
  var out = [];
  if (!acc) return out;
  lightningWalletsOf(st, acc.id).forEach(function (w) {
    lightningChannels(w).forEach(function (ch) {
      if (!ch.close || ch.id === includeId) out.push({ wallet: w, channel: ch });
    });
  });
  return out;
}

function lnOnchainAccounts(st) {
  return (st.accounts || []).filter(lightningChannelEligible);
}

function lnFillSelect(id, items, keep) {
  var el = document.getElementById(id);
  if (!el) return;
  var cur = keep ? el.value : '';
  el.innerHTML = '';
  items.forEach(function (it) { el.appendChild(lnOpt(it[0], it[1])); });
  if (cur && items.some(function (it) { return it[0] === cur; })) el.value = cur;
}

// Show the panel's fields for the current action / funder and refresh its
// pick lists. `prefill` refills the close amounts from the chosen channel.
function syncChannelPanel(prefill) {
  var panel = document.getElementById('t-channel');
  if (!panel || panel.hidden) return;
  var st = peekState();
  var acc = lnFormAccount(st);
  var editing = !!lnFormEdit;
  Array.prototype.forEach.call(panel.querySelectorAll('.ln-action-toggle button'), function (b) {
    var a = b.getAttribute('data-ln-action');
    b.setAttribute('aria-checked', a === lnFormAction ? 'true' : 'false');
    b.disabled = editing && a !== lnFormAction;
  });
  panel.setAttribute('data-action', lnFormAction);
  Array.prototype.forEach.call(panel.querySelectorAll('[data-ln-for]'), function (el) {
    el.hidden = el.getAttribute('data-ln-for') !== lnFormAction;
  });
  var onchain = lnOnchainAccounts(st).map(function (a) { return [a.id, a.name]; });
  var isOpen = lnFormAction === 'open';
  var isSplice = lnFormAction === 'splice';
  var isClose = lnFormAction === 'close';
  // Channel pick list (splice / close).
  var chs = lnFormChannels(st, acc, lnFormEdit ? lnFormEdit.channelId : null);
  lnShow('ln-channel-row', !isOpen);
  lnFillSelect('ln-channel', chs.map(function (e) {
    return [e.channel.id, lnChannelTitle(e.channel) + ' · ' + e.wallet.name];
  }), true);
  if (lnFormEdit && !isOpen) { var cs = document.getElementById('ln-channel'); if (cs) { cs.value = lnFormEdit.channelId; cs.disabled = true; } }
  else { var cs2 = document.getElementById('ln-channel'); if (cs2) cs2.disabled = false; }
  // Open
  var funder = uiVal('ln-funder', 'self');
  var self = funder !== 'peer';
  var wallets = acc ? lightningWalletsOf(st, acc.id).filter(function (w) { return lightningWalletStatus(w) !== 'archived'; }) : [];
  lnFillSelect('ln-wallet', wallets.map(function (w) { return [w.id, w.name]; }).concat([['__new', '+ New Lightning wallet']]), true);
  var wSel = document.getElementById('ln-wallet');
  if (wSel) wSel.disabled = !!(lnFormEdit && isOpen);
  lnShow('ln-wallet-name-row', isOpen && uiVal('ln-wallet', '__new') === '__new' && !editing);
  lnFillSelect('ln-source', onchain, true);
  lnShow('ln-source-row', isOpen && self);
  lnShow('ln-amount-row', isOpen && self);
  lnShow('ln-chainfee-row', isOpen && self);
  lnShow('ln-peeramt-row', isOpen && funder !== 'self');
  // Splice
  var dir = uiVal('ln-dir', 'in');
  lnFillSelect('ln-sp-account', (dir === 'out' ? [['', 'Paid to someone outside']] : []).concat(onchain), true);
  lnShow('ln-sp-payee-row', isSplice && dir === 'out' && lnVal('ln-sp-account') === '');
  // Close
  lnFillSelect('ln-cl-dest', onchain, true);
  // The account pickers start on the record's own account (and follow it
  // when the account changes); an edit keeps what it loaded.
  if (acc && !editing && lnDefaultsFor !== acc.id) {
    lnDefaultsFor = acc.id;
    uiSetVal('ln-source', acc.id);
    uiSetVal('ln-sp-account', acc.id);
    uiSetVal('ln-cl-dest', acc.id);
  }
  lnShow('ln-cl-avail-row', isClose && uiVal('ln-cl-kind', 'coop') === 'force');
  if (prefill && isClose && !lnFormEdit) lnPrefillClose(st);
  // Ids
  var ids = panel.querySelector('[data-ln-ids]');
  if (ids) ids.hidden = isClose;
  lnShow('ln-cl-txid-row', isClose);
  var txLabel = document.querySelector('label[for="ln-txid"]');
  if (txLabel && txLabel.firstChild) txLabel.firstChild.nodeValue = isSplice ? 'Splice transaction id (optional)' : 'Funding transaction id';
  var intro = document.getElementById('ln-intro');
  if (intro) {
    intro.textContent = isOpen
      ? 'Opening a channel moves sats from on-chain into a Lightning wallet (created on the first open). The wallet shows inside this account, in sats.'
      : isSplice ? 'Resize an open channel without closing it.'
        : 'The sats come back on-chain; whatever did not come back is the close cost.';
  }
  var sub = document.getElementById('t-submit');
  if (sub && !tradeSubmitBusy) sub.textContent = editing ? 'Save changes' : (isOpen ? 'Open channel' : isSplice ? 'Save splice' : 'Close channel');
  lnShow('ln-edit-actions', editing);
  lnPreview();
}

// Close defaults: when the picked channel is the only open one of its
// wallet, the whole wallet balance leaves.
function lnPrefillClose(st) {
  var id = lnVal('ln-channel');
  var found = id ? lightningFindChannel(st, id) : null;
  if (!found) return;
  var openInWallet = lightningChannels(found.wallet).filter(function (c) { return !c.close; });
  if (openInWallet.length === 1) {
    var bal = lightningBalanceAt(st.trades, found.wallet.id, null);
    uiSetVal('ln-cl-leaves', btcToSatsText(exactNumOrStr(bal > 0n ? bal : 0n, LIGHTNING_DECIMALS)));
  } else {
    uiSetVal('ln-cl-leaves', '');
  }
}

function lnPreview() {
  var out = document.getElementById('ln-preview');
  if (!out) return;
  var txt = '';
  try {
    if (lnFormAction === 'close') {
      var l = lnSatsMsat(lnVal('ln-cl-leaves'), true);
      var a = lnSatsMsat(lnVal('ln-cl-arrives'), true);
      if (l !== null && a !== null) {
        var cost = l - a;
        uiSetVal('ln-cl-cost', cost >= 0n ? btcToSatsText(exactNumOrStr(cost, LIGHTNING_DECIMALS)) : '');
        if (cost < 0n) txt = fmtSats(exactNumOrStr(-cost, LIGHTNING_DECIMALS)) + ' more came back than the channel held — booked as income.';
        else if (l > 0n && a === 0n) txt = 'Nothing came back: the ' + fmtSats(exactNumOrStr(l, LIGHTNING_DECIMALS)) + ' are booked as lost.';
      } else uiSetVal('ln-cl-cost', '');
    } else if (lnFormAction === 'open' && uiVal('ln-funder', 'self') !== 'peer') {
      var am = lnSatsMsat(lnVal('ln-amount'), true);
      var fe = lnSatsMsat(lnVal('ln-chainfee'), true);
      if (am !== null && fe !== null && am > 0n) txt = fmtSats(exactNumOrStr(am + fe, LIGHTNING_DECIMALS)) + ' leave on-chain, ' + fmtSats(exactNumOrStr(am, LIGHTNING_DECIMALS)) + ' arrive in Lightning.';
    } else if (lnFormAction === 'splice') {
      var sa = lnSatsMsat(lnVal('ln-sp-amount'), true);
      var sf = lnSatsMsat(lnVal('ln-sp-fee'), true);
      if (sa !== null && sf !== null && sa > 0n) {
        txt = uiVal('ln-dir', 'in') === 'in'
          ? fmtSats(exactNumOrStr(sa + sf, LIGHTNING_DECIMALS)) + ' leave on-chain, ' + fmtSats(exactNumOrStr(sa, LIGHTNING_DECIMALS)) + ' arrive in Lightning.'
          : fmtSats(exactNumOrStr(sa + sf, LIGHTNING_DECIMALS)) + ' leave Lightning, ' + fmtSats(exactNumOrStr(sa, LIGHTNING_DECIMALS)) + ' arrive on-chain.';
      }
    }
  } catch (e) { txt = ''; }
  out.textContent = txt;
  out.hidden = !txt;
}

// Channel mode on / off in the record dialog.
function syncChannelMode(on) {
  buildChannelPanel();
  var form = document.getElementById('trade-form');
  var panel = document.getElementById('t-channel');
  if (!form || !panel) return;
  form.classList.toggle('is-channel', !!on);
  panel.hidden = !on;
  if (on) {
    if (!lnVal('ln-date')) uiSetVal('ln-date', todayDmy());
    syncChannelPanel(true);
  } else {
    var sub = document.getElementById('t-submit');
    if (sub && !tradeSubmitBusy && /channel|splice/i.test(sub.textContent)) sub.textContent = editingTradeId ? 'Save changes' : 'Add record';
  }
}

function lnResetPanel() {
  ['ln-wallet-name', 'ln-amount', 'ln-chainfee', 'ln-peeramt', 'ln-lnfee', 'ln-peer', 'ln-sp-payee', 'ln-sp-amount', 'ln-sp-fee',
    'ln-cl-avail', 'ln-cl-leaves', 'ln-cl-arrives', 'ln-cl-cost', 'ln-txid', 'ln-vout', 'ln-scid', 'ln-cl-txid', 'ln-note'].forEach(function (id) { uiSetVal(id, ''); });
  uiSetVal('ln-funder', 'self');
  uiSetVal('ln-dir', 'in');
  uiSetVal('ln-cl-kind', 'coop');
  uiSetVal('ln-cl-by', 'self');
  ['ln-wallet', 'ln-source', 'ln-sp-account', 'ln-cl-dest', 'ln-channel'].forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
  uiSetVal('ln-date', todayDmy());
  lnFormEdit = null;
  lnFormAction = 'open';
  lnDefaultsFor = null;
  var side = document.getElementById('t-side');
  if (side) side.disabled = false;
}

// Open the record dialog on the channel type. opts: { action, channelId,
// walletId, edit: { action, channelId, spliceId } }.
function openChannelForm(parentId, opts) {
  opts = opts || {};
  var target = openPrefillTrade(parentId, true, 'channel');
  if (!target) return;
  buildChannelPanel();
  lnResetPanel();
  lnFormAction = opts.action || (opts.edit && opts.edit.action) || 'open';
  lnFormEdit = opts.edit || null;
  var side = document.getElementById('t-side');
  if (side) { side.value = 'channel'; side.disabled = !!lnFormEdit; }
  syncTradeTypeUI();
  if (opts.walletId) uiSetVal('ln-wallet', opts.walletId);
  if (opts.channelId) uiSetVal('ln-channel', opts.channelId);
  if (lnFormEdit) lnFillEdit(lnFormEdit);
  syncChannelPanel(!lnFormEdit);
  var title = document.getElementById('trade-dialog-title');
  if (title) title.textContent = lnFormEdit ? 'Edit channel ' + (lnFormEdit.action === 'open' ? 'open' : lnFormEdit.action) : 'Lightning channel';
}

// Prefill the panel from the stored channel event being edited.
function lnFillEdit(edit) {
  var st = peekState();
  var found = lightningFindChannel(st, edit.channelId);
  if (!found) return;
  var ch = found.channel;
  var w = found.wallet;
  var recs = lightningChannelRecords(st.trades, ch.id);
  function rec(pred) { for (var i = 0; i < recs.length; i++) if (pred(recs[i].channel)) return recs[i]; return null; }
  function walletDelta(t) { return t ? (lightningTradeDeltas(t).get(w.id) || 0n) : 0n; }
  function satsOf(msat) { return btcToSatsText(exactNumOrStr(msat < 0n ? -msat : msat, LIGHTNING_DECIMALS)); }
  uiSetVal('ln-channel', ch.id);
  if (edit.action === 'open') {
    uiSetVal('ln-funder', ch.funder);
    uiSetVal('ln-wallet', w.id);
    uiSetVal('ln-date', fmtDateDmy(ch.openedAt));
    var o = rec(function (c) { return c.action === 'open'; });
    if (o) {
      uiSetVal('ln-source', o.accountId);
      uiSetVal('ln-amount', satsOf(walletDelta(o)));
      uiSetVal('ln-chainfee', btcToSatsText(o.networkFee || 0));
      uiSetVal('ln-note', o.note || '');
    } else if (ch.note) uiSetVal('ln-note', ch.note);
    var f = rec(function (c) { return c.action === 'fee'; });
    if (f) uiSetVal('ln-lnfee', satsOf(walletDelta(f)));
    if (lnPresent(ch.peerAmount)) uiSetVal('ln-peeramt', btcToSatsText(ch.peerAmount));
    uiSetVal('ln-peer', ch.peer || '');
    uiSetVal('ln-txid', ch.fundingTxid || '');
    uiSetVal('ln-vout', lnPresent(ch.fundingVout) ? String(ch.fundingVout) : '');
    uiSetVal('ln-scid', ch.scid || '');
  } else if (edit.action === 'splice') {
    var sp = (ch.splices || []).filter(function (s) { return s.id === edit.spliceId; })[0];
    if (!sp) return;
    uiSetVal('ln-dir', sp.direction);
    uiSetVal('ln-date', fmtDateDmy(sp.at));
    var r = rec(function (c) { return c.spliceId === sp.id; });
    if (r) {
      var fee = exactScaledOf(r.networkFee || 0, LIGHTNING_DECIMALS) || 0n;
      var moved = walletDelta(r);
      var amt = (moved < 0n ? -moved : moved) - (sp.direction === 'out' ? fee : 0n);
      uiSetVal('ln-sp-amount', satsOf(amt));
      uiSetVal('ln-sp-fee', satsOf(fee));
      var other = sp.direction === 'in' ? r.accountId : ((transferOutputsOf(r)[0] || {}).toAccountId || '');
      syncChannelPanel(false);
      uiSetVal('ln-sp-account', other);
      if (sp.direction === 'out' && !other) uiSetVal('ln-sp-payee', (transferOutputsOf(r)[0] || {}).label || '');
      uiSetVal('ln-note', r.note || '');
    }
    uiSetVal('ln-txid', sp.fundingTxid || '');
    uiSetVal('ln-vout', lnPresent(sp.fundingVout) ? String(sp.fundingVout) : '');
    uiSetVal('ln-scid', sp.scid || '');
  } else if (edit.action === 'close' && ch.close) {
    uiSetVal('ln-cl-kind', ch.close.kind);
    uiSetVal('ln-cl-by', ch.close.by);
    uiSetVal('ln-cl-avail', ch.close.availableAt ? fmtDateDmy(ch.close.availableAt) : '');
    uiSetVal('ln-date', fmtDateDmy(ch.close.at));
    uiSetVal('ln-cl-txid', ch.close.txid || '');
    var flows = lightningChannelFlows(st, w, ch);
    uiSetVal('ln-cl-leaves', satsOf(flows.closeLeft));
    uiSetVal('ln-cl-arrives', satsOf(flows.closeArrived));
    var cr = rec(function (c) { return c.action === 'close' || c.action === 'close-surplus'; });
    if (cr) {
      var dest = '';
      lightningTradeDeltas(cr).forEach(function (v, accId) { if (accId !== w.id && v > 0n) dest = accId; });
      if (dest) uiSetVal('ln-cl-dest', dest);
      if (cr.channel.action === 'close' && cr.type === 'transfer') uiSetVal('ln-note', cr.note || '');
    }
  }
}

function lnParseDate(id) {
  var raw = lnVal(id);
  if (!raw) return '';
  return parseDateInput(raw) || 'bad';
}

// Save: runs the operation on a fresh copy and saves it, or shows the error.
function submitLightningChannel() {
  if (tradeSubmitBusy) return;
  tradeFormError(null);
  var st = loadState();
  var acc = lnFormAccount(st);
  if (!lightningChannelEligible(acc)) { tradeFormError('Lightning channels are recorded on an on-chain BTC account.'); return; }
  var date = lnParseDate('ln-date');
  if (!date || date === 'bad') { tradeFormError('Date must be a valid date in ' + normalizeDateFormat(activeDateFormat) + ' format.'); return; }
  var note = lnVal('ln-note');
  var res;
  var edit = lnFormEdit;
  if (lnFormAction === 'open') {
    var walletPick = uiVal('ln-wallet', '__new');
    res = lightningOpenChannel(st, {
      parentId: acc.id, channelId: edit ? edit.channelId : undefined,
      walletId: (!edit && walletPick && walletPick !== '__new') ? walletPick : undefined,
      newWalletName: lnVal('ln-wallet-name'),
      funder: uiVal('ln-funder', 'self'), sourceId: lnVal('ln-source') || acc.id, date: date,
      amountSats: lnVal('ln-amount'), onchainFeeSats: lnVal('ln-chainfee'), lnFeeSats: lnVal('ln-lnfee'),
      peerAmountSats: lnVal('ln-peeramt'), peer: lnVal('ln-peer'),
      fundingTxid: lnVal('ln-txid'), fundingVout: lnVal('ln-vout'), scid: lnVal('ln-scid'), note: note
    });
  } else if (lnFormAction === 'splice') {
    res = lightningSpliceChannel(st, {
      channelId: edit ? edit.channelId : lnVal('ln-channel'), spliceId: edit ? edit.spliceId : undefined,
      date: date, direction: uiVal('ln-dir', 'in'), amountSats: lnVal('ln-sp-amount'), onchainFeeSats: lnVal('ln-sp-fee'),
      accountId: lnVal('ln-sp-account'), payee: lnVal('ln-sp-payee'),
      fundingTxid: lnVal('ln-txid'), fundingVout: lnVal('ln-vout'), scid: lnVal('ln-scid'), note: note
    });
  } else {
    var avail = uiVal('ln-cl-kind', 'coop') === 'force' ? lnParseDate('ln-cl-avail') : '';
    if (avail === 'bad') { tradeFormError('“Funds available on” must be a valid date.'); return; }
    res = lightningCloseChannel(st, {
      channelId: edit ? edit.channelId : lnVal('ln-channel'), editing: !!edit, date: date,
      kind: uiVal('ln-cl-kind', 'coop'), by: uiVal('ln-cl-by', 'self'), availableAt: avail,
      leavesSats: lnVal('ln-cl-leaves'), arrivesSats: lnVal('ln-cl-arrives'), destId: lnVal('ln-cl-dest'),
      txid: lnVal('ln-cl-txid'), note: note
    });
  }
  if (!res || res.error) { tradeFormError((res && res.error) || 'Could not save the channel record.'); return; }
  if (!saveStateGuarded(st)) { tradeFormError('Storage unavailable — nothing was saved.'); return; }
  // Reference exec prices (value of fees in fiat) freeze in the background.
  var mainU = String(st.settings.mainCurrency || 'EUR').toUpperCase();
  (res.records || []).forEach(function (r) {
    try { freezeExecLock(r.id, 'BTC', r.date, mainU, 'crypto'); } catch (e) { /* the legacy async path covers it */ }
  });
  lnFormEdit = null;
  var side = document.getElementById('t-side');
  if (side) side.disabled = false;
  closeDialog('trade-dialog');
  refreshPrices();
  render();
}

function lnDeleteEditedEvent() {
  if (!lnFormEdit) return;
  var edit = lnFormEdit;
  var label = edit.action === 'open' ? 'this channel (its open record and fees)' : edit.action === 'close' ? 'this close (the channel reopens)' : 'this splice';
  confirmAction('Delete channel event', 'Delete ' + label + '? This cannot be undone.', 'Delete', true).then(function (ok) {
    if (!ok) return;
    var st = loadState();
    var res = lightningDeleteEvent(st, edit.channelId, edit.action === 'splice' ? 'splice' : edit.action, edit.spliceId);
    if (res.error) { tradeFormError(res.error); return; }
    if (!saveStateGuarded(st)) { tradeFormError('Storage unavailable — nothing was deleted.'); return; }
    lnFormEdit = null;
    var side = document.getElementById('t-side');
    if (side) side.disabled = false;
    closeDialog('trade-dialog');
    if (res.walletDeleted && accountDetailId() === res.walletId) {
      var parent = accountById(st, uiVal('t-account', ''));
      if (parent) navTo(parent.id); else navHome();
    }
    render();
  });
}

// Which channel event a linked record belongs to, for edit/delete routing.
function lnEventOfRecord(t) {
  if (!t || !t.channel) return null;
  var a = t.channel.action;
  if (a === 'open' || a === 'fee') return { action: 'open', channelId: t.channel.channelId };
  if (a === 'splice-in' || a === 'splice-out') return { action: 'splice', channelId: t.channel.channelId, spliceId: t.channel.spliceId };
  return { action: 'close', channelId: t.channel.channelId };
}

// Record card Edit on a channel record: the channel panel on that event.
function openChannelEditForRecord(t) {
  var st = peekState();
  var ev = lnEventOfRecord(t);
  var found = ev ? lightningFindChannel(st, ev.channelId) : null;
  if (!found) return false;
  openChannelForm(found.wallet.lightning.parentId, { edit: ev });
  return true;
}

// Record card Delete on a channel record: the whole event goes (its linked
// records and the channel change), never one leg alone.
function deleteChannelRecord(t) {
  var st = peekState();
  var ev = lnEventOfRecord(t);
  var found = ev ? lightningFindChannel(st, ev.channelId) : null;
  if (!found) return false;
  var label = ev.action === 'open' ? 'the channel open (the channel and its fees go too)' : ev.action === 'close' ? 'the channel close (the channel reopens)' : 'this splice';
  confirmAction('Delete channel event', 'This record belongs to a Lightning channel. Delete ' + label + '? This cannot be undone.', 'Delete', true).then(function (ok) {
    if (!ok) return;
    var s2 = loadState();
    var res = lightningDeleteEvent(s2, ev.channelId, ev.action, ev.spliceId);
    if (res.error) { showBanner(res.error); return; }
    if (!saveStateGuarded(s2)) return;
    if (res.walletDeleted && accountDetailId() === res.walletId) navTo(found.wallet.lightning.parentId);
    render();
  });
  return true;
}

// --- Section buttons (hooks called by js/ui/lightning-views.js) ---

function lnSmallButton(text, label, fn, cls) {
  var b = document.createElement('button');
  b.type = 'button';
  b.className = cls || 'ghost';
  b.textContent = text;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', function (e) { if (e && e.stopPropagation) e.stopPropagation(); fn(); });
  return b;
}

function lightningSectionActions(st, acc, actions) {
  if (!lightningChannelEligible(acc)) return;
  actions.appendChild(lnSmallButton('+ Channel', 'Open a Lightning channel from ' + acc.name, function () { openChannelForm(acc.id, { action: 'open' }); }));
  actions.appendChild(lnSmallButton('+ Wallet', 'Add a custodial Lightning wallet to ' + acc.name, function () { addLightningWallet(acc.id); }));
}

function lightningChannelSectionActions(st, wallet, actions) {
  var parent = lightningParentOf(st, wallet.id);
  if (!parent) return;
  var status = lightningWalletStatus(wallet);
  if (status !== 'archived') {
    actions.appendChild(lnSmallButton('+ Channel', 'Open a channel into ' + wallet.name, function () { openChannelForm(parent.id, { action: 'open', walletId: wallet.id }); }));
  }
  var empty = lightningBalanceAt(st.trades, wallet.id, null) === 0n && !lightningChannels(wallet).some(function (c) { return !c.close; });
  if (status === 'archived') {
    actions.appendChild(lnSmallButton('Restore', 'Restore ' + wallet.name, function () { lnArchive(wallet.id, null); }));
  } else if (empty && (wallet.lightning.custodial || status === 'closed')) {
    actions.appendChild(lnSmallButton('Archive', 'Archive ' + wallet.name, function () { lnArchive(wallet.id, todayStr()); }));
  }
}

function lnArchive(walletId, date) {
  var st = loadState();
  var res = lightningArchiveWallet(st, walletId, date);
  if (res.error) { showBanner(res.error); return; }
  if (!saveStateGuarded(st)) return;
  render();
}

function lightningChannelActions(st, wallet, ch, actions) {
  var parent = lightningParentOf(st, wallet.id);
  if (!parent) return;
  if (!ch.close) {
    actions.appendChild(lnSmallButton('Splice', 'Splice ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { action: 'splice', channelId: ch.id }); }, 'debt-position-update'));
    actions.appendChild(lnSmallButton('Close', 'Close ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { action: 'close', channelId: ch.id }); }, 'debt-position-update'));
    actions.appendChild(lnSmallButton('Edit', 'Edit the open of ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { edit: { action: 'open', channelId: ch.id } }); }, 'debt-position-update'));
  } else {
    actions.appendChild(lnSmallButton('Edit close', 'Edit the close of ' + lnChannelTitle(ch), function () { openChannelForm(parent.id, { edit: { action: 'close', channelId: ch.id } }); }, 'debt-position-update'));
  }
}

// "Add Lightning wallet": a custodial / channel-less wallet, opened at once
// (rename it from its menu).
function addLightningWallet(parentId) {
  var st = loadState();
  var made = lightningCreateWallet(st, parentId, 'Lightning', true);
  if (made.error) { showBanner(made.error); return; }
  if (!saveStateGuarded(st)) return;
  navTo(made.id);
  render();
}

// --- Sats inputs inside a Lightning wallet ---
// While the record dialog is on a Lightning wallet, its quantity inputs show
// and take sats, but every reader in the app still gets BTC: the inputs'
// `value` is wrapped (getter: sats text -> exact BTC text; setter: BTC ->
// sats text), so the form logic, previews and validation run unchanged.
var lnSatsOn = false;
var LN_SATS_INPUT_IDS = ['t-qty', 't-selfrecv', 't-networkfee'];
var lnNativeValue = null;

// Exact decimal shifts, no float: '1234.567' sats <-> '0.00001234567' BTC.
// Anything that is not a plain number passes through untouched (the form's
// own validation reports it).
function lnSatsTextToBtcText(raw) {
  var s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (s === '') return s;
  // Plain decimals only ("1234.567", ".5", "21."). Anything else (signs,
  // exponents, separators) reads as not-a-number, never as BTC.
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s) || s.length > 60) return 'NaN';
  var sc = exactScaledOf(s, 22);
  if (sc === null) return 'NaN';
  return exactToStringTrim(sc, 30);
}
function lnBtcTextToSatsText(raw) {
  var s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (s === '') return s;
  var sc = exactScaledOf(s, 30);
  if (sc === null) return s;
  return exactToStringTrim(sc, 22);
}

function lnInstallSatsValue(el) {
  if (!el || el.__lnSats) return;
  if (!lnNativeValue) {
    try { lnNativeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value'); } catch (e) { lnNativeValue = null; }
  }
  if (!lnNativeValue || !lnNativeValue.get || !lnNativeValue.set) return;
  var nat = lnNativeValue;
  try {
    Object.defineProperty(el, 'value', {
      configurable: true,
      get: function () { var v = nat.get.call(this); return lnSatsOn ? lnSatsTextToBtcText(v) : v; },
      set: function (v) { nat.set.call(this, lnSatsOn ? lnBtcTextToSatsText(v) : v); }
    });
    el.__lnSats = true;
  } catch (e) { /* the input keeps native behavior */ }
}

function lnInstallRowSats(row) {
  if (!row || !row.querySelectorAll) return;
  Array.prototype.forEach.call(row.querySelectorAll('.rec-qty, .rec-fee, .src-qty, .src-fee'), function (el) {
    lnInstallSatsValue(el);
    lnSatsPlaceholder(el);
  });
}

function lnSatsInputs() {
  var list = [];
  LN_SATS_INPUT_IDS.forEach(function (id) { var el = document.getElementById(id); if (el) list.push(el); });
  Array.prototype.forEach.call(document.querySelectorAll('#trade-form .rec-qty, #trade-form .rec-fee, #trade-form .src-qty, #trade-form .src-fee'), function (el) { list.push(el); });
  return list;
}

function lnSatsPlaceholder(el) {
  if (!el) return;
  if (!el.hasAttribute('data-ph-btc')) el.setAttribute('data-ph-btc', el.getAttribute('placeholder') || '');
  el.setAttribute('placeholder', lnSatsOn ? 'sats, e.g. 21000' : el.getAttribute('data-ph-btc'));
}

// The type-option texts and labels that read differently in a wallet.
var LN_TYPE_TEXT = {
  income: ['Income (reward / airdrop)', 'Receive payment (income)'],
  expense: ['Expense / fee', 'Send payment / fee (expense)'],
  transfer: ['Transfer (self move + gas)', 'Transfer (to another wallet, swap out)']
};
var LN_LABEL_SATS = { 't-qty-label': 1, 't-selfrecv-label': 1 };

// Called at the end of every record-form type sync: switches the sats
// layer on or off with the selected account and converts typed values so
// their meaning never changes (1000 sats stay 1000 sats, shown as BTC).
function lnSyncSatsMode() {
  LN_SATS_INPUT_IDS.forEach(function (id) { lnInstallSatsValue(document.getElementById(id)); });
  var acc = null;
  try { acc = accountById(peekState(), uiVal('t-account', '')); } catch (e) { acc = null; }
  var want = isLightningAccount(acc) && uiVal('t-side', 'buy') !== 'channel';
  if (want !== lnSatsOn) {
    var inputs = lnSatsInputs();
    var asBtc = inputs.map(function (el) { return el.value; }); // read in the old unit, as BTC
    lnSatsOn = want;
    inputs.forEach(function (el, i) { el.value = asBtc[i]; }); // write back in the new unit
  }
  lnSatsInputs().forEach(lnSatsPlaceholder);
  // Asset type lists only (a cash account's short list keeps its own texts).
  var side = document.getElementById('t-side');
  if (side && side.options && side.options.length >= 6) {
    Array.prototype.forEach.call(side.options, function (o) {
      var t = LN_TYPE_TEXT[o.value];
      if (t) o.textContent = t[lnSatsOn ? 1 : 0];
    });
  }
  Object.keys(LN_LABEL_SATS).forEach(function (id) {
    var lab = document.getElementById(id);
    if (!lab || !lab.firstChild || lab.firstChild.nodeType !== 3) return;
    // The type sync rewrites these labels every time, so only the sats
    // wording is added here (and dropped with the unit it replaces).
    var txt = lab.firstChild.nodeValue.replace(/ \(sats\)$/, '');
    lab.firstChild.nodeValue = lnSatsOn ? txt.replace(/\s*\(in [A-Z0-9._-]+\)/, '') + ' (sats)' : txt;
  });
  var nf = document.querySelector('label[for="t-networkfee"]');
  if (nf && nf.firstChild && nf.firstChild.nodeType === 3) {
    nf.firstChild.nodeValue = lnSatsOn ? 'Transfer fees (sats)' : 'Transfer fees (in same asset)';
  }
}
