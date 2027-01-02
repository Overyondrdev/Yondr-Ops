// Every /brand/ file the app refers to ships with it (platform sweep, 2 Jan 2027: the dark-mode logo
// /brand/yondr-off-white.svg was referenced by the UI kit's shell but missing, so dark mode showed a broken image).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('every /brand/ file referenced in public/ exists', () => {
  const missing = [];
  for (const f of readdirSync('public')) {
    if (!/\.(js|css|html)$/.test(f) || f === 'yondr-shell.js') continue; // the shell's own comment shows an example
    for (const [, path] of readFileSync(join('public', f), 'utf8').matchAll(/['"(](\/brand\/[\w./-]+\.(?:svg|png|woff2))/g)) {
      if (!existsSync(join('public', path))) missing.push(`${f}: ${path}`);
    }
  }
  assert.deepEqual(missing, []);
});
