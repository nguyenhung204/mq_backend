#!/usr/bin/env node
// Fails when the production build ships test helpers or spec files
// (guards the swc `ignore` globs in nest-cli.json). Run after `pnpm build`.
const fs = require('fs');
const path = require('path');

const dist = path.join(__dirname, '..', 'dist');
if (!fs.existsSync(dist)) {
  console.error('check-dist: dist/ not found, run `pnpm build` first');
  process.exit(2);
}
const bad = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (path.relative(dist, p) === path.join('common', 'testing')) bad.push(p);
      else walk(p);
    } else if (/\.spec\.(js|js\.map|d\.ts)$/.test(e.name)) {
      bad.push(p);
    }
  }
})(dist);
if (bad.length) {
  console.error(`check-dist: ${bad.length} test file(s) in dist:\n${bad.slice(0, 10).join('\n')}`);
  process.exit(1);
}
console.log('check-dist: ok (no spec files or common/testing in dist)');
