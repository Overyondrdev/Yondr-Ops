// Launch switches (src/checks.js LAUNCHED): a portal's checks stay off until it is live, so a host that is deployed
// later (Yondr Tasks: production at "ship it") never pages "site down", and a host not yet listed in the Access
// Bypass app never raises config_drift. Its resources are still expected in the inventory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEEP, EXPECTED_INVENTORY, GATE, GATED_HOSTS, LAUNCHED, WORKERS, isLive } from '../src/checks.js';
import { PORTALS } from '../src/roles.js';

test('Yondr Tasks: live since 11 Dec 2026, production and staging both checked', () => {
  assert.equal(LAUNCHED.tasks, true, 'launched 11 Dec 2026');
  assert.equal(LAUNCHED['tasks-staging'], true);
  assert.ok(GATE.some((c) => c.id === 'gate:staging-tasks'));
  assert.ok(GATE.some((c) => c.id === 'gate:tasks' && new URL(c.url).hostname === 'tasks.overyondrdev.com'));
  const gated = new Set(GATED_HOSTS);
  assert.ok(gated.has('staging-tasks.overyondrdev.com'));
  assert.ok(gated.has('tasks.overyondrdev.com'), 'listed in the Access Bypass app at launch');
  assert.ok(WORKERS.some((w) => w.worker === 'yondr-tasks-staging' && w.staging));
  assert.ok(WORKERS.some((w) => w.worker === 'yondr-tasks' && !w.staging));
  assert.ok(DEEP.checks.some((c) => c.id === 'deep:tasks'));
  assert.ok(PORTALS.some((p) => p.id === 'tasks'));
  for (const kind of ['workers', 'd1', 'r2']) for (const n of ['yondr-tasks', 'yondr-tasks-staging']) assert.ok(EXPECTED_INVENTORY[kind].includes(n), `${kind} ${n}`);
});

test('isLive: entries without a launch switch are always on', () => {
  assert.equal(isLive({ id: 'x' }), true);
  assert.equal(isLive({ id: 'x', launch: 'tasks' }), LAUNCHED.tasks);
  assert.equal(isLive({ id: 'x', launch: 'unknown' }), false);
});
