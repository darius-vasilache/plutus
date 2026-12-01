'use strict';
// Lightning channel bookkeeping: what Open / Splice / Close records do to the
// state, and the guardrails around them. Pure state functions (no DOM): each
// operation mutates the given state (a loadState() copy) and returns
// { error } or { walletId, channelId, records: [new record ids] }. On an
// error the caller simply does not save the copy.
//
// Amounts come in as sats text (msat allowed where Lightning-side) and are
// stored as BTC on the msat grid. Money moves are ordinary records:
//   Open (self / dual funded): a transfer from an on-chain BTC account into
//     the wallet: sent = contribution + on-chain fee, the fee is the
//     transfer's network fee, so cost basis moves with the coins.
//   Fees taken in Lightning at open (liquidity / LSP fees, amounts held
//     back): an expense in the wallet.
//   Splice in: a transfer from an on-chain account into the wallet.
//   Splice out: a transfer from the wallet to an on-chain account, or to an
//     outside recipient (a payment).
//   Close: a transfer from the wallet to an on-chain account. What left
//     Lightning minus what arrived on-chain is the close cost (closing fee,
//     the trimmed msat, anchors, in-flight payments): the network fee of
//     the transfer. Nothing arrived: an expense (lost). More arrived than
//     the channel held (a penalty claimed from a cheating peer): the surplus
//     is income in the destination account.

var LN_SEED_QTY = '1000000000';

function lnUnits(raw) {
  return (raw === undefined || raw === null) ? '' : String(raw).trim();
}

// Sats text -> msat BigInt (null for garbage). Empty is 0 when `optional`.
function lnSatsMsat(raw, optional) {
  var s = lnUnits(raw);
  if (s === '') return optional ? 0n : null;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  if (satsOverPrecise(s)) return null;
  return exactScaledOf(s, 3);
}

function lnBtc(msat) {
  return exactNumOrStr(msat, LIGHTNING_DECIMALS);
}

function lnMain(st) {
  return String((st && st.settings && st.settings.mainCurrency) || 'EUR').toUpperCase();
}

function lnBaseRecord(st, type, accountId, date, note) {
  var main = lnMain(st);
  var r = {
    id: uid(),
    type: type,
    symbol: 'BTC',
    total: 0,
    currency: main,
    date: date,
    fee: 0,
    feeCurrency: main,
    note: note || '',
    fxLock: { pair: main + '/' + main, rate: 1, source: '1:1', interpolated: false },
    accountId: accountId,
    createdAt: new Date().toISOString()
  };
  return r;
}

function lnTransfer(st, fromId, toId, sentMsat, feeMsat, date, note, link, txid, label) {
  var r = lnBaseRecord(st, 'transfer', fromId, date, note);
  r.qty = lnBtc(sentMsat);
  r.networkFee = lnBtc(feeMsat);
  var out = { qty: lnBtc(sentMsat - feeMsat) };
  if (toId) out.toAccountId = toId;
  else out.label = String(label || 'Payment').slice(0, 80);
  r.outputs = [out];
  if (txid) r.txid = txid;
  r.channel = link;
  return r;
}

function lnExpense(st, accountId, msat, date, note, link) {
  var r = lnBaseRecord(st, 'expense', accountId, date, note);
  r.qty = lnBtc(msat);
  r.channel = link;
  return r;
}

function lnIncome(st, accountId, msat, date, note, link) {
  var r = lnBaseRecord(st, 'income', accountId, date, note);
  r.qty = lnBtc(msat);
  r.channel = link;
  return r;
}

// Splits `total` (msat BigInt) in proportion to `weights` (BigInts >= 0),
// in steps of `unit` msat (1000n: whole sats, for on-chain amounts; 1n:
// msat, for Lightning amounts). Each part is rounded down to the unit and
// whatever is left goes to the largest weight (the first of equal ones), so
// the parts always add up to the total exactly. All-zero weights split
// evenly. A total that is not a multiple of the unit leaves its sub-unit
// part with the largest weight too.
function lightningSplit(total, weights, unit) {
  var n = (weights || []).length;
  if (!n) return [];
  var u = unit && unit > 0n ? unit : 1n;
  var tot = total > 0n ? total : 0n;
  var w = weights.map(function (x) { return (typeof x === 'bigint' && x > 0n) ? x : 0n; });
  var sum = w.reduce(function (a, b) { return a + b; }, 0n);
  if (sum === 0n) { w = w.map(function () { return 1n; }); sum = BigInt(n); }
  var big = 0;
  for (var i = 1; i < n; i++) if (w[i] > w[big]) big = i;
  var parts = w.map(function (x) { return ((tot * x / sum) / u) * u; });
  var used = parts.reduce(function (a, b) { return a + b; }, 0n);
  parts[big] += tot - used;
  return parts;
}

// Exact BTC deltas of one record per account (msat BigInt), without the
// engines' clamping: every source is seeded with a huge balance first, so
// the walk shows what the record itself moves.
function lightningTradeDeltas(t) {
  var out = new Map();
  if (!t || ledgerSym(t) !== 'BTC' || typeof t.accountId !== 'string' || t.accountId === '') return out;
  var srcIds = t.type === 'transfer' ? transferSourceIds(t) : [t.accountId];
  if (!srcIds.length) srcIds = [t.accountId];
  var seeds = srcIds.map(function (id) {
    return { type: 'buy', symbol: 'BTC', date: '0000-01-01', qty: LN_SEED_QTY, accountId: id };
  });
  var seedSc = exactScaledOf(LN_SEED_QTY, LIGHTNING_DECIMALS);
  var walk = exactQtyHeldMap(seeds.concat([t]));
  walk.db.forEach(function (sc, key) {
    var parts = String(key).split('\u0001');
    if (parts[1] !== 'BTC') return;
    var d = sc - (srcIds.indexOf(parts[0]) !== -1 ? seedSc : 0n);
    if (d !== 0n) out.set(parts[0], d);
  });
  return out;
}

function lnTouches(t, ids) {
  if (!t) return false;
  if (ids[t.accountId]) return true;
  if (t.type !== 'transfer') return false;
  var all = transferSourceIds(t).concat(transferDestIds(t));
  for (var i = 0; i < all.length; i++) if (ids[all[i]]) return true;
  return false;
}

// First point where one of `accountIds` would hold less than nothing (exact
// msat walk, date order, store order within a date), or null.
// { trade, accountId, available (msat), needed (msat) }
function lightningExactShortfall(trades, accountIds) {
  var ids = dict();
  (accountIds || []).forEach(function (id) { if (id) ids[id] = true; });
  var list = ledgerSortByDate((trades || []).filter(function (t) {
    return t && ledgerSym(t) === 'BTC' && lnTouches(t, ids);
  }));
  var bal = new Map();
  for (var i = 0; i < list.length; i++) {
    var deltas = lightningTradeDeltas(list[i]);
    var hit = null;
    deltas.forEach(function (d, acc) {
      if (hit || !ids[acc]) return;
      var have = bal.get(acc) || 0n;
      var next = have + d;
      if (next < 0n) hit = { trade: list[i], accountId: acc, available: have, needed: -d };
      bal.set(acc, next);
    });
    if (hit) return hit;
  }
  return null;
}

// Exact BTC held by an account at the end of `date` (inclusive), msat.
function lightningBalanceAt(trades, accountId, date) {
  var ids = dict();
  ids[accountId] = true;
  var total = 0n;
  (trades || []).forEach(function (t) {
    if (!t || ledgerSym(t) !== 'BTC' || !lnTouches(t, ids)) return;
    if (date && String(t.date || '') > date) return;
    var d = lightningTradeDeltas(t).get(accountId);
    if (d) total += d;
  });
  return total;
}

function lnAccName(st, id) {
  var a = accountById(st, id);
  return a ? String(a.name) : 'the account';
}

function lnShortfallError(st, hit) {
  if (!hit) return null;
  var isLn = isLightningAccount(accountById(st, hit.accountId));
  var amt = function (m) { return isLn ? fmtSats(lnBtc(m)) : fmtQty(lnBtc(m), 'BTC') + ' BTC'; };
  return 'Not enough in ' + lnAccName(st, hit.accountId) + ' on ' + fmtDateDmy(hit.trade.date) +
    ': needs ' + amt(hit.needed) + ', but only ' + amt(hit.available) + ' would be available.';
}

// Whole-state guardrails after an operation touching `accountIds`.
function lightningCheck(st, accountIds, newRecords) {
  var trades = st.trades || [];
  // On-chain BTC accounts only ever move whole satoshis.
  var recs = newRecords || [];
  for (var r = 0; r < recs.length; r++) {
    var bad = null;
    lightningTradeDeltas(recs[r]).forEach(function (d, acc) {
      if (bad) return;
      var a = accountById(st, acc);
      if (a && !isLightningAccount(a) && d % 1000n !== 0n) bad = a;
    });
    if (bad) return bad.name + ' is on-chain: it can only send or receive whole sats.';
  }
  var seenWallets = dict();
  for (var i = 0; i < (accountIds || []).length; i++) {
    var w = accountById(st, accountIds[i]);
    if (!w || !isLightningAccount(w) || seenWallets[w.id]) continue;
    seenWallets[w.id] = true;
    var chs = lightningChannels(w);
    for (var c = 0; c < chs.length; c++) {
      var other = lightningIdOwner(st, lightningChannelIds(chs[c]), chs[c].id);
      if (other) return 'That channel id is already used by a channel in ' + other.wallet.name + '.';
    }
    if (!isValidLightningBlock(w, st.accounts)) return 'These channel details do not fit together — check the dates and ids.';
    // Records in a channel wallet stay inside its lifetime.
    var start = lightningWalletStartDate(w);
    var end = lightningWalletEndDate(w);
    var one = dict();
    one[w.id] = true;
    for (var k = 0; k < trades.length; k++) {
      var t = trades[k];
      if (!t || !lnTouches(t, one)) continue;
      if (start && t.date < start) return w.name + ' has a record on ' + fmtDateDmy(t.date) + ', before its first channel opened.';
      if (end && t.date > end) return w.name + ' has a record on ' + fmtDateDmy(t.date) + ', after its last channel closed.';
    }
  }
  var hit = lightningExactShortfall(trades, accountIds);
  // Older data the engines already clamp (an oversell recorded long ago)
  // must not block unrelated saves: only a shortfall this change brings in
  // counts.
  if (hit && lnBaselineTrades && lightningExactShortfall(lnBaselineTrades, accountIds)) return null;
  return lnShortfallError(st, hit);
}

// The trades as they were before the running operation (set by lnAtomic and
// lightningDraftError), for the pre-existing-shortfall rule above.
var lnBaselineTrades = null;

function lnValidDate(d) {
  return isValidDateStr(d) && !isFutureEverywhereDateStr(d);
}

function lnIdsFrom(input) {
  var o = {};
  var tx = lnUnits(input.fundingTxid).toLowerCase();
  if (tx) o.fundingTxid = tx;
  var vo = lnUnits(input.fundingVout);
  if (vo !== '') o.fundingVout = /^\d+$/.test(vo) ? Number(vo) : NaN;
  var sc = lnUnits(input.scid);
  if (sc) o.scid = sc;
  return o;
}

function lnIdsError(o, required) {
  if (o.fundingTxid !== undefined && !isLightningTxid(o.fundingTxid)) return 'A transaction id is 64 hexadecimal characters.';
  if (o.fundingVout !== undefined && !isLightningVout(o.fundingVout)) return 'The output index is a whole number (0, 1, 2…).';
  if (o.fundingVout !== undefined && o.fundingTxid === undefined) return 'An output index needs its funding transaction id.';
  if (o.scid !== undefined && !isLightningScid(o.scid)) return 'A channel id looks like 834567x1234x1 (block x transaction x output).';
  if (required && o.fundingTxid === undefined && o.scid === undefined) return 'Enter the funding transaction id or the channel id, so the channel can be recognized when it closes.';
  return null;
}

// Removes the matching linked records; returns the store index of the first
// one (where an edit puts its replacements, so same-day order is kept), or
// -1 when none matched.
function lnRemoveRecords(st, pred) {
  var pos = -1;
  var kept = [];
  (st.trades || []).forEach(function (t) {
    if (t && t.channel && pred(t.channel, t)) { if (pos === -1) pos = kept.length; return; }
    kept.push(t);
  });
  st.trades = kept;
  return pos;
}

function lnInsertRecords(st, made, pos) {
  if (pos < 0 || pos > st.trades.length) { made.forEach(function (r) { st.trades.push(r); }); return; }
  Array.prototype.splice.apply(st.trades, [pos, 0].concat(made));
}

function lnUniqueWalletName(st, parentId, wanted) {
  var base = String(wanted || '').trim() || 'Lightning';
  var names = dict();
  (st.accounts || []).forEach(function (a) { if (a) names[String(a.name).toLowerCase()] = true; });
  if (!names[base.toLowerCase()]) return base;
  for (var n = 2; n < 1000; n++) if (!names[(base + ' ' + n).toLowerCase()]) return base + ' ' + n;
  return base + ' ' + uid();
}

// A new Lightning wallet under `parentId`. Returns the account or { error }.
function lightningCreateWallet(st, parentId, name, custodial) {
  var parent = accountById(st, parentId);
  if (!parent || isLightningAccount(parent) || String(parent.ticker).toUpperCase() !== 'BTC' || (parent.kind && parent.kind !== 'crypto')) {
    return { error: 'Lightning wallets belong to an on-chain BTC account.' };
  }
  var nm = lnUniqueWalletName(st, parentId, name);
  if (nm.length > 80) return { error: 'Keep the wallet name under 80 characters.' };
  var w = { id: uid(), name: nm, ticker: 'BTC', kind: 'crypto', createdAt: new Date().toISOString(), lightning: { parentId: parentId, channels: [] } };
  if (custodial) w.lightning.custodial = true;
  if (parent.color) w.color = parent.color;
  st.accounts.push(w);
  return w;
}

function lnWalletFor(st, input, parentId) {
  if (input.walletId) {
    var w = accountById(st, input.walletId);
    if (!w || !isLightningAccount(w) || w.lightning.parentId !== parentId) return { error: 'Pick one of this account’s Lightning wallets.' };
    if (lightningWalletStatus(w) === 'archived') return { error: w.name + ' is archived — restore it first.' };
    return { wallet: w, created: false };
  }
  var made = lightningCreateWallet(st, parentId, input.newWalletName, false);
  if (made.error) return made;
  return { wallet: made, created: true };
}

function lnOnchainBtc(st, id) {
  var a = accountById(st, id);
  return (a && !isLightningAccount(a) && String(a.ticker).toUpperCase() === 'BTC' && (!a.kind || a.kind === 'crypto')) ? a : null;
}

// Open a channel (or, with input.channelId, change an existing open).
// input: { parentId, sourceId?, walletId? | newWalletName?, funder, date,
//   amountSats, onchainFeeSats, lnFeeSats, peerAmountSats, peer,
//   fundingTxid, fundingVout, scid, note, channelId? }
function lnOpenChannelImpl(st, input) {
  input = input || {};
  var editing = !!input.channelId;
  var parent = lnOnchainBtc(st, input.parentId);
  if (!parent) return { error: 'Channels are opened from an on-chain BTC account.' };
  if (LN_FUNDERS.indexOf(input.funder) === -1) return { error: 'Choose who funded the channel.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  var self = input.funder !== 'peer';
  var amount = lnSatsMsat(input.amountSats, !self);
  var chainFee = lnSatsMsat(input.onchainFeeSats, true);
  var lnFee = lnSatsMsat(input.lnFeeSats, true);
  var peerAmt = lnSatsMsat(input.peerAmountSats, true);
  if (amount === null || chainFee === null || lnFee === null || peerAmt === null) return { error: 'Enter amounts in sats (up to 3 decimals for millisats).' };
  if (self && amount <= 0n) return { error: 'Enter how many sats you put into the channel.' };
  if (!self && (amount !== 0n || chainFee !== 0n)) return { error: 'A channel the peer funded moves nothing from your on-chain account.' };
  if (amount % 1000n !== 0n || chainFee % 1000n !== 0n) return { error: 'On-chain amounts are whole sats.' };
  if (input.funder === 'peer' && peerAmt <= 0n) return { error: 'Enter the channel size the peer funded.' };
  var source = self ? lnOnchainBtc(st, input.sourceId || input.parentId) : null;
  if (self && !source) return { error: 'Pick the on-chain BTC account that funded the channel.' };
  var ids = lnIdsFrom(input);
  var idErr = lnIdsError(ids, true);
  if (idErr) return { error: idErr };
  var peer = lnUnits(input.peer);
  if (peer.length > LN_PEER_MAX) return { error: 'Keep the peer name under ' + LN_PEER_MAX + ' characters.' };
  var note = lnUnits(input.note);

  var wallet, created = false, ch, pos = -1;
  if (editing) {
    var found = lightningFindChannel(st, input.channelId);
    if (!found) return { error: 'That channel no longer exists.' };
    wallet = found.wallet;
    if (wallet.lightning.parentId !== parent.id) return { error: 'That channel belongs to another account.' };
    ch = found.channel;
    pos = lnRemoveRecords(st, function (c) { return c.channelId === ch.id && (c.action === 'open' || c.action === 'fee'); });
    ['peer', 'fundingTxid', 'fundingVout', 'scid', 'peerAmount', 'note'].forEach(function (k) { try { delete ch[k]; } catch (e) { ch[k] = undefined; } });
  } else {
    var wf = lnWalletFor(st, input, parent.id);
    if (wf.error) return wf;
    wallet = wf.wallet;
    created = wf.created;
    ch = { id: uid() };
    wallet.lightning.channels.push(ch);
  }
  ch.funder = input.funder;
  ch.openedAt = input.date;
  if (peer) ch.peer = peer;
  normalizeLightningIds(ids, ch);
  if (peerAmt > 0n) ch.peerAmount = lnBtc(peerAmt);
  if (note) ch.note = note.slice(0, LN_NOTE_MAX);

  var link = { walletId: wallet.id, channelId: ch.id, action: 'open' };
  var made = [];
  if (self) {
    made.push(lnTransfer(st, source.id, wallet.id, amount + chainFee, chainFee, input.date, note, link, ids.fundingTxid));
  }
  if (lnFee > 0n) {
    made.push(lnExpense(st, wallet.id, lnFee, input.date, 'Channel fees' + (peer ? ' · ' + peer : ''),
      { walletId: wallet.id, channelId: ch.id, action: 'fee' }));
  }
  // An edited open keeps its place in the store; a new one goes last.
  lnInsertRecords(st, made, pos);
  var touched = [wallet.id].concat(source ? [source.id] : []);
  var err = lightningCheck(st, touched, made);
  if (err) return { error: lnFeeOrderHint(err, lnFee, self) };
  return { walletId: wallet.id, channelId: ch.id, walletCreated: created, records: made };
}

function lnFeeOrderHint(err, lnFee, self) {
  if (lnFee > 0n && !self && /^Not enough in/.test(err)) {
    return err + ' Record the payment that funded those fees first.';
  }
  return err;
}

// { wallet, channel } for a channel id, or null.
function lightningFindChannel(st, channelId) {
  var all = lightningAllChannels(st);
  for (var i = 0; i < all.length; i++) if (all[i].channel.id === channelId) return all[i];
  return null;
}

// Splice into or out of an open channel (or, with input.spliceId, change
// an existing splice). input: { channelId, date, direction: 'in'|'out',
//   amountSats, onchainFeeSats, accountId (on-chain account; '' with
//   direction 'out' = paid to someone outside), payee, fundingTxid,
//   fundingVout, scid, note, spliceId? }
function lnSpliceChannelImpl(st, input) {
  input = input || {};
  var found = lightningFindChannel(st, input.channelId);
  if (!found) return { error: 'Pick the channel to resize.' };
  var wallet = found.wallet;
  var ch = found.channel;
  if (input.direction !== 'in' && input.direction !== 'out') return { error: 'Choose splice in or splice out.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  if (ch.close && !input.spliceId) return { error: 'That channel is closed.' };
  var amount = lnSatsMsat(input.amountSats, false);
  var chainFee = lnSatsMsat(input.onchainFeeSats, true);
  if (amount === null || chainFee === null) return { error: 'Enter amounts in sats.' };
  if (amount <= 0n) return { error: 'Enter how many sats the splice moved.' };
  if (amount % 1000n !== 0n || chainFee % 1000n !== 0n) return { error: 'On-chain amounts are whole sats.' };
  var acctId = lnUnits(input.accountId);
  var onchain = acctId ? lnOnchainBtc(st, acctId) : null;
  if (input.direction === 'in' && !onchain) return { error: 'Pick the on-chain BTC account the sats came from.' };
  if (acctId && !onchain) return { error: 'Pick an on-chain BTC account.' };
  var ids = lnIdsFrom(input);
  var idErr = lnIdsError(ids, false);
  if (idErr) return { error: idErr };
  var note = lnUnits(input.note);
  var splices = Array.isArray(ch.splices) ? ch.splices : (ch.splices = []);
  var sp, pos = -1;
  if (input.spliceId) {
    sp = null;
    for (var i = 0; i < splices.length; i++) if (splices[i].id === input.spliceId) sp = splices[i];
    if (!sp) return { error: 'That splice no longer exists.' };
    pos = lnRemoveRecords(st, function (c) { return c.channelId === ch.id && c.spliceId === sp.id; });
    ['fundingTxid', 'fundingVout', 'scid'].forEach(function (k) { try { delete sp[k]; } catch (e) { sp[k] = undefined; } });
  } else {
    sp = { id: uid() };
    splices.push(sp);
  }
  sp.at = input.date;
  sp.direction = input.direction;
  normalizeLightningIds(ids, sp);
  // Keep splices in date order (equal dates keep entry order).
  splices.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
  var link = { walletId: wallet.id, channelId: ch.id, action: input.direction === 'in' ? 'splice-in' : 'splice-out', spliceId: sp.id };
  var rec = input.direction === 'in'
    ? lnTransfer(st, onchain.id, wallet.id, amount + chainFee, chainFee, input.date, note, link, ids.fundingTxid)
    : lnTransfer(st, wallet.id, onchain ? onchain.id : '', amount + chainFee, chainFee, input.date, note, link, ids.fundingTxid, lnUnits(input.payee) || 'Splice-out payment');
  lnInsertRecords(st, [rec], pos);
  var err = lightningCheck(st, [wallet.id].concat(onchain ? [onchain.id] : []), [rec]);
  if (err) return { error: err };
  return { walletId: wallet.id, channelId: ch.id, spliceId: sp.id, records: [rec] };
}

// Close a channel (or change its close). input: { channelId, date, kind:
//   'coop'|'force', by: 'self'|'peer', availableAt?, leavesSats (msat
//   allowed), arrivesSats (whole sats), destId (on-chain account), txid?, note }
function lnCloseChannelImpl(st, input) {
  input = input || {};
  var found = lightningFindChannel(st, input.channelId);
  if (!found) return { error: 'Pick the channel that closed.' };
  var wallet = found.wallet;
  var ch = found.channel;
  if (ch.close && !input.editing) return { error: 'That channel is already closed.' };
  if (!lnValidDate(input.date)) return { error: 'Enter a valid date (not in the future).' };
  if (LN_CLOSE_KINDS.indexOf(input.kind) === -1) return { error: 'Choose how the channel closed.' };
  if (LN_CLOSERS.indexOf(input.by) === -1) return { error: 'Choose who closed the channel.' };
  var avail = lnUnits(input.availableAt);
  if (avail && input.kind !== 'force') avail = '';
  if (avail && (!isValidDateStr(avail) || avail < input.date)) return { error: 'The funds unlock on or after the close date.' };
  var leaves = lnSatsMsat(input.leavesSats, true);
  var arrives = lnSatsMsat(input.arrivesSats, true);
  if (leaves === null || arrives === null) return { error: 'Enter amounts in sats (up to 3 decimals for what leaves Lightning).' };
  if (arrives % 1000n !== 0n) return { error: 'What arrives on-chain is whole sats.' };
  var dest = lnOnchainBtc(st, input.destId);
  if (arrives > 0n && !dest) return { error: 'Pick the on-chain BTC account the sats came back to.' };
  var txid = lnUnits(input.txid).toLowerCase();
  if (txid && !isLightningTxid(txid)) return { error: 'A transaction id is 64 hexadecimal characters.' };
  var note = lnUnits(input.note);
  var pos = input.editing ? lnRemoveRecords(st, function (c) { return c.channelId === ch.id && (c.action === 'close' || c.action === 'close-surplus'); }) : -1;
  ch.close = { at: input.date, kind: input.kind, by: input.by };
  if (avail) ch.close.availableAt = avail;
  if (txid) ch.close.txid = txid;
  var link = { walletId: wallet.id, channelId: ch.id, action: 'close' };
  var made = [];
  if (leaves > 0n && arrives === 0n) {
    made.push(lnExpense(st, wallet.id, leaves, input.date, note || 'Channel closed — nothing came back', link));
  } else if (arrives > 0n && arrives <= leaves) {
    made.push(lnTransfer(st, wallet.id, dest.id, leaves, leaves - arrives, input.date, note, link, txid));
  } else if (arrives > leaves) {
    // Whole sats only on-chain: the channel's sub-sat part is trimmed, the
    // rest of what came back is income.
    var wholeLeaves = leaves - (leaves % 1000n);
    if (leaves > 0n && wholeLeaves > 0n) made.push(lnTransfer(st, wallet.id, dest.id, leaves, leaves - wholeLeaves, input.date, note, link, txid));
    else if (leaves > 0n) made.push(lnExpense(st, wallet.id, leaves, input.date, 'Channel close — sub-sat remainder', link));
    made.push(lnIncome(st, dest.id, arrives - wholeLeaves, input.date, 'Channel close — more came back than the channel held',
      { walletId: wallet.id, channelId: ch.id, action: 'close-surplus' }));
  }
  lnInsertRecords(st, made, pos);
  var err = lightningCheck(st, [wallet.id].concat(dest ? [dest.id] : []), made);
  if (err) return { error: err };
  return { walletId: wallet.id, channelId: ch.id, records: made };
}

// Undo one channel event. 'close' reopens the channel; a splice goes only
// when nothing follows it; 'open' removes the channel and is refused while
// splices or a close exist. A wallet left with no channel and no record
// that this open created goes too.
function lnDeleteEventImpl(st, channelId, action, spliceId) {
  var found = lightningFindChannel(st, channelId);
  if (!found) return { error: 'That channel no longer exists.' };
  var wallet = found.wallet;
  var ch = found.channel;
  var touched = [wallet.id];
  function collect(pred) {
    (st.trades || []).forEach(function (t) {
      if (t && t.channel && t.channel.channelId === ch.id && pred(t.channel)) {
        transferSourceIds(t).concat(transferDestIds(t)).concat([t.accountId]).forEach(function (id) { if (id) touched.push(id); });
      }
    });
  }
  if (action === 'close') {
    if (!ch.close) return { error: 'That channel is not closed.' };
    var pred = function (c) { return c.action === 'close' || c.action === 'close-surplus'; };
    collect(pred);
    lnRemoveRecords(st, function (c) { return c.channelId === ch.id && pred(c); });
    delete ch.close;
  } else if (action === 'splice-in' || action === 'splice-out' || action === 'splice') {
    var list = Array.isArray(ch.splices) ? ch.splices : [];
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === spliceId) idx = i;
    if (idx === -1) return { error: 'That splice no longer exists.' };
    if (ch.close || idx !== list.length - 1) return { error: 'Delete the later events of this channel first (its close or later splices).' };
    var sp = function (c) { return c.spliceId === spliceId; };
    collect(sp);
    lnRemoveRecords(st, function (c) { return c.channelId === ch.id && sp(c); });
    list.splice(idx, 1);
    if (!list.length) delete ch.splices;
  } else if (action === 'open' || action === 'fee') {
    if (ch.close || (Array.isArray(ch.splices) && ch.splices.length)) return { error: 'Delete the later events of this channel first (its close or splices).' };
    collect(function () { return true; });
    lnRemoveRecords(st, function (c) { return c.channelId === ch.id; });
    wallet.lightning.channels = lightningChannels(wallet).filter(function (c) { return c.id !== ch.id; });
    var hasRecords = (st.trades || []).some(function (t) { var o = dict(); o[wallet.id] = true; return lnTouches(t, o); });
    if (!wallet.lightning.channels.length && !wallet.lightning.custodial && !hasRecords) {
      st.accounts = st.accounts.filter(function (a) { return a.id !== wallet.id; });
      return { walletDeleted: true, walletId: wallet.id };
    }
  } else {
    return { error: 'Unknown channel event.' };
  }
  var err = lightningCheck(st, touched, []);
  if (err) return { error: err.replace(/^Not enough in/, 'Removing this would leave too little in') };
  return { walletId: wallet.id, channelId: ch.id };
}

// Archive a wallet whose balance is zero (custodial wallets, or any wallet
// the owner stopped using); null date restores it.
function lnArchiveWalletImpl(st, walletId, date) {
  var w = accountById(st, walletId);
  if (!w || !isLightningAccount(w)) return { error: 'That is not a Lightning wallet.' };
  if (!date) { delete w.lightning.archivedAt; return { walletId: w.id }; }
  if (!lnValidDate(date)) return { error: 'Enter a valid date (not in the future).' };
  var open = lightningChannels(w).filter(function (c) { return !c.close; });
  if (open.length) return { error: 'Close its open channels first.' };
  if (lightningBalanceAt(st.trades, w.id, null) !== 0n) return { error: 'Only an empty wallet can be archived — move its sats out first.' };
  w.lightning.archivedAt = date;
  var err = lightningCheck(st, [w.id], []);
  if (err) { delete w.lightning.archivedAt; return { error: err }; }
  return { walletId: w.id };
}

// What a channel's linked records add up to, in msat: own contribution
// (opens and splices in, net of on-chain fees), taken out (splices out),
// fees taken in Lightning, what left at close and what came back.
function lightningChannelFlows(st, wallet, ch) {
  var f = { contributed: 0n, splicedOut: 0n, lnFees: 0n, closeLeft: 0n, closeArrived: 0n };
  lightningChannelRecords(st.trades, ch.id).forEach(function (t) {
    var d = lightningTradeDeltas(t);
    var w = d.get(wallet.id) || 0n;
    var a = t.channel.action;
    if (a === 'open' || a === 'splice-in') f.contributed += w;
    else if (a === 'splice-out') f.splicedOut += -w;
    else if (a === 'fee') f.lnFees += -w;
    else if (a === 'close') {
      f.closeLeft += -w;
      d.forEach(function (v, acc) { if (acc !== wallet.id && v > 0n) f.closeArrived += v; });
    } else if (a === 'close-surplus') {
      d.forEach(function (v) { if (v > 0n) f.closeArrived += v; });
    }
  });
  return f;
}

// Channel size as far as the records know: own contribution net of splices
// out, plus what the peer put in.
function lightningChannelCapacity(st, wallet, ch) {
  var f = lightningChannelFlows(st, wallet, ch);
  var peer = lnPresent(ch.peerAmount) ? (exactScaledOf(ch.peerAmount, LIGHTNING_DECIMALS) || 0n) : 0n;
  var cap = f.contributed - f.splicedOut + peer;
  return cap > 0n ? cap : 0n;
}

// Force-closed channels whose funds are still time-locked, for the
// Lightning section of the receiving account and of the wallet's parent:
// [{ wallet, channel, destId, amount (msat), availableAt }].
function lightningLockedCloses(st, accountIds, asOf) {
  var ids = dict();
  (accountIds || []).forEach(function (id) { ids[id] = true; });
  var out = [];
  lightningAllChannels(st).forEach(function (e) {
    if (lightningChannelStatus(e.channel, asOf) !== 'closing') return;
    lightningChannelRecords(st.trades, e.channel.id).forEach(function (t) {
      if (t.channel.action !== 'close' && t.channel.action !== 'close-surplus') return;
      lightningTradeDeltas(t).forEach(function (v, acc) {
        // Shown on the receiving account and on the wallet's own parent.
        if (acc === e.wallet.id || v <= 0n || !(ids[acc] || ids[e.wallet.lightning.parentId])) return;
        out.push({ wallet: e.wallet, channel: e.channel, destId: acc, amount: v, availableAt: e.channel.close.availableAt });
      });
    });
  });
  return out;
}

// Every operation is atomic: on an error the state is put back exactly as
// it was, so a refused change never leaves a half-done copy behind.
function lnAtomic(st, fn) {
  var snap = JSON.stringify({ a: st.accounts || [], t: st.trades || [] });
  var res;
  lnBaselineTrades = (st.trades || []).slice();
  try { res = fn(); } catch (e) { res = { error: 'Something went wrong — nothing was changed.' }; }
  lnBaselineTrades = null;
  if (res && res.error) {
    var back = JSON.parse(snap);
    st.accounts = back.a;
    st.trades = back.t;
  }
  return res;
}
function lightningOpenChannel(st, input) { return lnAtomic(st, function () { return lnOpenChannelImpl(st, input); }); }
function lightningSpliceChannel(st, input) { return lnAtomic(st, function () { return lnSpliceChannelImpl(st, input); }); }
function lightningCloseChannel(st, input) { return lnAtomic(st, function () { return lnCloseChannelImpl(st, input); }); }
function lightningDeleteEvent(st, channelId, action, spliceId) { return lnAtomic(st, function () { return lnDeleteEventImpl(st, channelId, action, spliceId); }); }
function lightningArchiveWallet(st, walletId, date) { return lnAtomic(st, function () { return lnArchiveWalletImpl(st, walletId, date); }); }

// A record saved through the regular record form (a payment in a wallet, a
// transfer into or out of one): the Lightning guardrails for it. Null when
// it touches no Lightning wallet or passes; otherwise the error text.
function lightningDraftError(st, trade, editingId) {
  if (!trade || ledgerSym(trade) !== 'BTC') return null;
  var ids = [trade.accountId];
  if (trade.type === 'transfer') ids = ids.concat(transferSourceIds(trade), transferDestIds(trade));
  var touchesLn = ids.some(function (id) { return isLightningAccount(accountById(st, id)); });
  if (!touchesLn) return null;
  var trades = [];
  var placed = false;
  (st.trades || []).forEach(function (t) {
    if (editingId && t && t.id === editingId) { trades.push(trade); placed = true; return; }
    trades.push(t);
  });
  if (!placed) trades.push(trade);
  var copy = { accounts: st.accounts, trades: trades, settings: st.settings };
  lnBaselineTrades = st.trades || [];
  try { return lightningCheck(copy, ids.filter(Boolean), [trade]); } finally { lnBaselineTrades = null; }
}

// Deleting accounts would also delete records of a Lightning channel whose
// wallet stays (the account a channel was funded from or closed into): the
// channel would be left half-recorded. Returns the refusal text, or null.
function lightningAccountDeleteBlock(st, ids) {
  var deleting = dict();
  (ids || []).forEach(function (id) { if (typeof id === 'string' && id !== '') deleting[id] = true; });
  var trades = (st && st.trades) || [];
  for (var i = 0; i < trades.length; i++) {
    var t = trades[i];
    if (!t || !t.channel || deleting[t.channel.walletId]) continue;
    var hits = [t.accountId].concat(t.type === 'transfer' ? transferSourceIds(t).concat(transferDestIds(t)) : []);
    for (var k = 0; k < hits.length; k++) {
      if (!deleting[hits[k]]) continue;
      var w = accountById(st, t.channel.walletId);
      var acc = accountById(st, hits[k]);
      return (acc ? acc.name : 'This account') + ' holds records of a Lightning channel in ' + (w ? w.name : 'a Lightning wallet') +
        ' (' + fmtDateDmy(t.date) + '). Edit or delete that channel event first.';
    }
  }
  return null;
}
