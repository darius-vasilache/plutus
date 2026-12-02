#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {appScripts,appSource,root}=require('./app-source');
appScripts().forEach(f=>execFileSync(process.execPath,['--check',path.join(root,f)],{stdio:'pipe'}));
// Source checks ignore layout (spaces, line breaks): they pin the code
// paths, not how the code is laid out.
const flat=t=>t.replace(/\s+/g,'');
const s=flat(appSource());
const has=snippet=>s.includes(flat(snippet));
assert(has('function syncTradeTypeUI()'));
assert(has('var multiSource = transferHasAdditionalSources(srcRows);'));
assert(has("if (selfRawSub !== '')"));
assert(has('srcRows.length === 1 && rows.length === 1'));
assert(has('srcRows.forEach(function (sr) { if (qtyOverPrecise(sr.qty, symbol, acc) || qtyOverPrecise(sr.fee, symbol, acc)) precBad = true; });'));
assert(has("allowSourceOverlap=readSourceRows().length>1"));
assert(has("if(srcRows.length===1)rows.forEach(function(r){if(r.kind==='internal'&&srcIds[r.accountId])recConflict=r.accountId;});"));
assert(has("if (accPick.id === accountId && !multiSource)"));
assert(has("return transferArrivalFor(t, accountId) - transferSourceQtyFor(t, accountId);"));
assert(has("var sourceOverlapAllowed = Array.isArray(t.sources) && t.sources.length > 1;"));
assert(has("if(isTransferOutputInternal(o)&&String(o.toAccountId).trim()===accountId)sum+=transferRowArrival(o,t.symbol);"));
console.log('multi-source transfer regression checks passed');
