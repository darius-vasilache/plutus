#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(
  path.join(__dirname, '..', '.github', 'workflows', 'market-history.yml'), 'utf8');
const collect = workflow.split('\n  publish:')[0];

assert.ok(collect.includes(
  'git clone --depth 1 --branch developing https://github.com/sebaptcd/plutus.git source'),
  'the archive collector must use the canonical source repository');
assert.equal(collect.includes('uses: actions/checkout@v5'), false,
  'the collector must not check out inoculens/plutus/developing');
assert.equal((collect.match(/working-directory: source/g) || []).length, 4,
  'dependency installation, validation, archive restore and collection use canonical source');
assert.ok(collect.includes('scripts/requirements-collector.txt'),
  'the pinned dependency manifest must be present in the source checkout');
assert.ok(workflow.includes('path: source/market-history/'),
  'the collector artifact includes the generated market-history directory');

assert.ok(workflow.includes("github.ref == 'refs/heads/main'"),
  'only production-main runs may publish the live archive');
assert.ok(workflow.includes('name: Check out the production repository'),
  'the publish job checks out production main, not the disposable branch');
assert.ok(workflow.includes('          ref: main'),
  'the archive publishing git workspace is based on inoculens/plutus main');

console.log('market history workflow source checks passed');
