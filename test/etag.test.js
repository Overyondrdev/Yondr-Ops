// Revalidation answers 304 also for the weak ETag Cloudflare hands out when it compresses a response (W/"…"):
// platform sweep, 2 Jan 2027.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { etagMatches } from '../src/index.js';

test('etagMatches: strong, weak, lists and *', () => {
  assert.ok(etagMatches('"abc"', '"abc"'));
  assert.ok(etagMatches('W/"abc"', '"abc"'), 'Cloudflare weakened it');
  assert.ok(etagMatches('"x", W/"abc"', '"abc"'));
  assert.ok(etagMatches('*', '"abc"'));
  assert.ok(!etagMatches('W/"abd"', '"abc"'));
  assert.ok(!etagMatches(null, '"abc"'));
});
