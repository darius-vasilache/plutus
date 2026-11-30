#!/usr/bin/env node
'use strict';
// Lightning: msat precision (BTC's exact grid is 11 decimals; on-chain entry
// stays at satoshis), sats units for Lightning wallets.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};
function createApp() {
  const store = new Map();
  const C = {
    console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date, Intl,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
    fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
    requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: a => a, subtle: {} },
    history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
  };
  C.window = C; C.self = C; C.globalThis = C;
  vm.createContext(C);
  vm.runInContext(src, C, { filename: 'app-scripts.js' });
  return C;
}
const C = createApp();
const acc = (id, ticker, extra) => Object.assign({ id, name: id, ticker, kind: 'crypto', createdAt: '2026-01-01T00:00:00.000Z' }, extra || {});
const J = x => JSON.parse(JSON.stringify(x));
const onchain = acc('btc', 'BTC');
const ln = acc('ln', 'BTC', { lightning: { parentId: 'btc' } });

// --- Precision: grid vs entry ---
assert.equal(C.qtyDecimals('BTC'), 11, 'BTC balances run on a msat grid');
assert.equal(C.qtyEntryDecimals('BTC'), 8, 'on-chain BTC entry stays at satoshis');
assert.equal(C.qtyEntryDecimals('BTC', onchain), 8);
assert.equal(C.qtyEntryDecimals('BTC', ln), 11, 'Lightning wallets accept msat');
assert.equal(C.qtyEntryDecimals('ETH', ln), 18, 'the Lightning widening is BTC-only');
assert.equal(C.isLightningAccount(ln), true);
assert.equal(C.isLightningAccount(onchain), false);
assert.equal(C.isLightningAccount(acc('x', 'ETH', { lightning: { parentId: 'btc' } })), false, 'only BTC accounts are Lightning wallets');
assert.equal(C.qtyOverPrecise('0.123456789', 'BTC'), true, 'on-chain BTC still rejects sub-satoshi');
assert.equal(C.qtyOverPrecise('0.123456789', 'BTC', onchain), true);
assert.equal(C.qtyOverPrecise('0.12345678901', 'BTC', ln), false, 'msat fits a Lightning wallet');
assert.equal(C.qtyOverPrecise('0.123456789012', 'BTC', ln), true, 'below a msat is still too precise');
assert.match(C.qtyPrecisionError('BTC'), /BTC allows at most 8 decimals/);
assert.match(C.qtyPrecisionError('BTC', ln), /millisats/);
assert.equal(C.qtyOffGrid('0.12345678901', 'BTC'), false, 'stored msat amounts are on the grid');
assert.equal(C.qtyOffGrid('0.123456789012', 'BTC'), true);

// Every 8-decimal amount sits on the 11-decimal grid exactly.
assert.equal(C.exactScaledOf('0.00001726', 11), 1726000n);
assert.equal(C.exactQtyValue('0.1', 'BTC'), 0.1, 'stored shapes stay numbers when they round-trip');
assert.equal(C.exactQtyValue('0.00012345678', 'BTC'), 0.00012345678);

// --- Display: satoshis, msat only when present ---
assert.equal(C.qtyDisplayTrim('0.10000000000', 'BTC'), '0.10000000');
assert.equal(C.qtyDisplayTrim('0.10000000', 'BTC'), '0.10000000');
assert.equal(C.qtyDisplayTrim('0.00012345678', 'BTC'), '0.00012345678');
assert.equal(C.btcFixedText(1), '1.00000000');
assert.equal(C.btcFixedText('-0.00000000001'), '-0.00000000001');
assert.equal(C.fmtQty(0.1, 'BTC').replace(/[^0-9.]/g, ''), '0.10000000');
assert.equal(C.fmtQty(0.00012345678, 'BTC').replace(/[^0-9.]/g, ''), '0.00012345678');
assert.equal(C.fmtQty('0.00012345678', 'BTC').replace(/[^0-9.]/g, ''), '0.00012345678');

// --- Sats units ---
assert.equal(C.satsToBtc('1234.567'), 0.00001234567);
assert.equal(C.satsToBtc('100000000'), 1);
assert.equal(C.satsToBtc('1'), 1e-8);
assert.equal(C.satsToBtc('abc'), null);
assert.equal(C.satsOverPrecise('1.234'), false);
assert.equal(C.satsOverPrecise('1.2345'), true);
assert.equal(C.satsOverPrecise('1.2340'), false, 'trailing zeros are not precision');
assert.equal(C.btcToSatsText(0.00001234567), '1234.567');
assert.equal(C.btcToSatsText('0.00001'), '1000');
assert.equal(C.btcToMsat(0.00001234567), 1234567n);
const plain = s => s.replace(/[\s  ,]/g, '');
assert.equal(plain(C.fmtSats(0.00001234567)), '1234.567sats');
assert.equal(plain(C.fmtSats(0.0001)), '10000sats', 'whole sats print without decimals');
assert.equal(plain(C.fmtSats('0.000000015')), '1.5sats', 'msat digits are trimmed');
assert.equal(plain(C.fmtSats(-0.00000001)), '-1sats');
assert.equal(plain(C.fmtSats(0.00001, true)), '1000');
assert.equal(C.fmtSats('x'), '—');
// Round trip: sats text -> BTC -> sats text is exact at every msat.
for (const s of ['0.001', '1', '21.5', '999999.999', '2100000000000000']) {
  assert.equal(C.btcToSatsText(C.satsToBtc(s)), s.replace(/\.?0+$/, m => m.includes('.') ? '' : m));
}

// --- Data model: wallets and channels ---
const TX = 'a'.repeat(64);
const TX2 = 'b'.repeat(64);
const chan = (id, extra) => Object.assign({ id, funder: 'self', openedAt: '2026-03-01', fundingTxid: TX, fundingVout: 0, peer: 'ACINQ' }, extra || {});
const wallet = (id, channels, extra) => acc(id, 'BTC', Object.assign({ lightning: Object.assign({ parentId: 'btc', channels }, extra || {}) }));
const accts = (...ws) => [onchain, acc('eth', 'ETH'), ...ws];
const okWallet = wallet('w1', [chan('c1')]);
assert.equal(C.isValidLightningBlock(okWallet, accts(okWallet)), true);
assert.equal(C.isValidLightningBlock(wallet('w0', []), accts()), true, 'a wallet may have no channel yet');
assert.equal(C.isValidLightningBlock(wallet('w0', [], { custodial: true }), accts()), true);
assert.equal(C.isValidLightningChannel(chan('c', { fundingTxid: undefined, fundingVout: undefined, scid: '834567x1234x1' })), true, 'a short channel id alone identifies a channel');
assert.equal(C.isValidLightningChannel(chan('c', { scid: '834567x1234x1' })), true);
assert.equal(C.isValidLightningChannel(chan('c', { fundingVout: undefined })), true, 'the output index is optional');
assert.equal(C.isValidLightningChannel(chan('c', { funder: 'peer', peerAmount: 0.01 })), true);
assert.equal(C.isValidLightningChannel(chan('c', {
  splices: [{ id: 's1', at: '2026-04-01', direction: 'in', fundingTxid: TX2, fundingVout: 1 }],
  close: { at: '2026-05-01', kind: 'force', by: 'peer', availableAt: '2026-05-08', txid: 'c'.repeat(64) }
})), true);
for (const [bad, why] of [
  [wallet('w', [], { parentId: 'eth' }), 'the parent is a BTC account'],
  [wallet('w', [], { parentId: 'nope' }), 'the parent exists'],
  [wallet('w', [], { parentId: 'w' }), 'not its own parent'],
  [Object.assign(wallet('w', []), { ticker: 'ETH' }), 'wallets hold BTC'],
  [Object.assign(wallet('w', []), { groupId: 'btc' }), 'wallets never join a group'],
  [wallet('w', [], { custodial: 'yes' }), 'custodial is a strict flag'],
  [wallet('w', [], { archivedAt: 'soon' }), 'archive dates are dates'],
  [wallet('w', [chan('c1'), chan('c1', { fundingVout: 1 })]), 'channel ids are unique'],
  [wallet('w', [chan('c1'), chan('c2')]), 'two channels on one funding outpoint'],
  [wallet('w', [chan('c1', { fundingVout: undefined }), chan('c2', { fundingVout: 3 })]), 'a bare txid clashes with any output of it'],
  [wallet('w', [chan('c1', { scid: '1x2x3' }), chan('c2', { fundingTxid: TX2, scid: '1x2x3' })]), 'short channel ids are unique'],
  [wallet('w', [chan('c1', { funder: 'bank' })]), 'funder is self, peer or dual'],
  [wallet('w', [chan('c1', { fundingTxid: 'xyz' })]), 'funding txids are 64 hex'],
  [wallet('w', [chan('c1', { fundingTxid: undefined, fundingVout: undefined })]), 'a channel needs an id'],
  [wallet('w', [chan('c1', { scid: '12-34-5' })]), 'short channel ids are block x tx x output'],
  [wallet('w', [chan('c1', { fundingVout: -1 })]), 'output indexes are non-negative integers'],
  [wallet('w', [chan('c1', { openedAt: '2026-02-30' })]), 'opened on a real date'],
  [wallet('w', [chan('c1', { close: { at: '2026-02-01', kind: 'coop', by: 'self' } })]), 'a close never precedes the open'],
  [wallet('w', [chan('c1', { close: { at: '2026-04-01', kind: 'coop', by: 'self', availableAt: '2026-04-09' } })]), 'only force closes lock funds'],
  [wallet('w', [chan('c1', { close: { at: '2026-04-01', kind: 'force', by: 'self', availableAt: '2026-03-20' } })]), 'funds unlock after the close'],
  [wallet('w', [chan('c1', { close: { at: '2026-04-01', kind: 'rage', by: 'self' } })]), 'close kinds are coop or force'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-04-01', direction: 'in' }], close: { at: '2026-03-15', kind: 'coop', by: 'self' } })]), 'a close never precedes a splice'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-02-01', direction: 'in' }] })]), 'a splice never precedes the open'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-04-01', direction: 'in', fundingTxid: TX, fundingVout: 0 }] })]), 'a splice gets a new outpoint'],
  [wallet('w', [chan('c1', { splices: [{ id: 's', at: '2026-04-01', direction: 'sideways' }] })]), 'splices go in or out'],
  [wallet('w', [chan('c1', { peerAmount: -1 })]), 'peer amounts are non-negative'],
  [wallet('w', [chan('c1', { peer: 'x'.repeat(121) })]), 'peer names are capped']
]) {
  assert.equal(C.isValidLightningBlock(bad, accts(bad)), false, why);
}
const nested = wallet('w2', [], { parentId: 'w1' });
assert.equal(C.isValidLightningBlock(nested, accts(okWallet, nested)), false, 'wallets never nest');

// Normalization: through storage, ids lower-cased, junk dropped, groups refused.
const stored = {
  settings: {}, priceOverrides: {}, trades: [],
  accounts: [onchain, wallet('w1', [chan('c1', { fundingTxid: 'A'.repeat(64), peer: '  Peer  ' })]),
    acc('sub', 'BTC', { groupId: 'w1' }), Object.assign(wallet('bad', [chan('c9', { funder: 'bank' })]), {})]
};
C.localStorage.setItem(C.STORAGE_KEY, JSON.stringify(stored));
const loaded = C.loadState();
const w1 = loaded.accounts.find(a => a.id === 'w1');
assert.equal(w1.lightning.parentId, 'btc');
assert.equal(w1.lightning.channels[0].fundingTxid, 'a'.repeat(64));
assert.equal(w1.lightning.channels[0].peer, 'Peer');
assert.equal(loaded.accounts.find(a => a.id === 'sub').groupId, undefined, 'nothing groups under a wallet');
assert.equal(loaded.accounts.find(a => a.id === 'bad').lightning, undefined, 'an invalid block leaves a plain BTC account');

// Lookups
assert.deepEqual(J(C.lightningWalletsOf(loaded, 'btc').map(a => a.id)), ['w1']);
assert.equal(C.lightningParentOf(loaded, 'w1').id, 'btc');
assert.equal(C.lightningParentOf(loaded, 'btc'), null);
assert.deepEqual(J(C.lightningFoldIds(loaded, onchain)), ['w1']);
assert.deepEqual(J(C.lightningFoldIds(loaded, w1)), []);
assert.equal(C.lightningIdOwner(loaded, ['op:' + 'a'.repeat(64) + ':0']).channel.id, 'c1');
assert.equal(C.lightningIdOwner(loaded, ['tx:' + 'a'.repeat(64)]).channel.id, 'c1', 'a bare txid finds its outpoints');
assert.equal(C.lightningIdOwner(loaded, ['op:' + 'a'.repeat(64) + ':1']), null, 'another output of a batch is free');
assert.equal(C.lightningIdOwner(loaded, ['op:' + 'a'.repeat(64) + ':0'], 'c1'), null, 'the edited channel itself does not count');

// Status
const closing = chan('c', { close: { at: '2026-05-01', kind: 'force', by: 'self', availableAt: '2026-05-08' } });
assert.equal(C.lightningChannelStatus(chan('c'), '2026-06-01'), 'open');
assert.equal(C.lightningChannelStatus(closing, '2026-05-03'), 'closing');
assert.equal(C.lightningChannelStatus(closing, '2026-05-08'), 'closed');
assert.equal(C.lightningWalletStatus(wallet('w', [closing]), '2026-05-03'), 'active');
assert.equal(C.lightningWalletStatus(wallet('w', [closing]), '2026-05-09'), 'closed');
assert.equal(C.lightningWalletStatus(wallet('w', [closing], { custodial: true }), '2026-05-09'), 'active');
assert.equal(C.lightningWalletStatus(wallet('w', [], { archivedAt: '2026-05-09' })), 'archived');
assert.equal(C.lightningWalletEndDate(wallet('w', [closing, chan('d', { fundingVout: 1 })])), null);
assert.equal(C.lightningWalletEndDate(wallet('w', [closing])), '2026-05-01');
assert.equal(C.lightningWalletStartDate(wallet('w', [closing, chan('d', { fundingVout: 1, openedAt: '2026-01-05' })])), '2026-01-05');
const spliced = chan('c', { scid: '1x1x1', splices: [{ id: 's', at: '2026-04-01', direction: 'in', fundingTxid: TX2, fundingVout: 2 }] });
assert.deepEqual(J(C.lightningChannelCurrentIds(spliced)), { fundingTxid: TX2, fundingVout: 2 });

// Record links
assert.equal(C.isValidChannelLink(undefined), true);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'open' }), true);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'splice-in', spliceId: 's' }), true);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'splice-in' }), false, 'splice links name their splice');
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'open', spliceId: 's' }), false);
assert.equal(C.isValidChannelLink({ walletId: 'w1', channelId: 'c1', action: 'teleport' }), false);
assert.equal(C.isValidChannelLink('c1'), false);
const tr = { type: 'transfer', symbol: 'BTC', date: '2026-03-01', qty: 0.0101, networkFee: 0.0001, accountId: 'btc', toAccountId: 'w1', txid: TX,
  channel: { walletId: 'w1', channelId: 'c1', action: 'open' } };
assert.equal(C.isValidImportTrade(tr, ['btc', 'w1'], loaded.accounts), true);
assert.equal(C.isValidImportTrade(Object.assign({}, tr, { channel: { walletId: 'w1' } }), ['btc', 'w1'], loaded.accounts), false);
assert.equal(C.isValidImportTrade({ type: 'buy', symbol: 'BTC', date: '2026-03-01', qty: 1, total: 100, currency: 'EUR', accountId: 'btc' }, ['btc']), true, 'plain buys still validate');

console.log('lightning tests passed');
