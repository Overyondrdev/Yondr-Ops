// Launch switches (src/checks.js LAUNCHED): a portal's checks stay off until it is live, so a host that is deployed
// later (Yondr Tasks: production at "ship it") never pages "site down", and a host not yet listed in the Access
// Bypass app never raises config_drift. Its resources are still expected in the inventory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEEP, EXPECTED_INVENTORY, GATE, GATED_HOSTS, LAUNCHED, WORKERS, isLive } from '../src/checks.js';
import { PORTALS } from '../src/roles.js';

test('Yondr Tasks checks are off until launched', () => {
  assert.equal(LAUNCHED.tasks, false, 'flip at "ship it"');
  const TASK_HOSTS = ['tasks.overyondrdev.com', 'staging-tasks.overyondrdev.com'];
  assert.ok(!GATE.some((c) => TASK_HOSTS.includes(new URL(c.url).hostname)));
  assert.ok(!GATED_HOSTS.some((h) => TASK_HOSTS.includes(h)), 'no Access warning for an unlisted host');
  assert.ok(!DEEP.checks.some((c) => c.id === 'deep:tasks'));
  assert.ok(!WORKERS.some((w) => w.worker.startsWith('yondr-tasks')));
  assert.ok(!PORTALS.some((p) => p.id === 'tasks'));
  for (const kind of ['workers', 'd1', 'r2']) for (const n of ['yondr-tasks', 'yondr-tasks-staging']) assert.ok(EXPECTED_INVENTORY[kind].includes(n), `${kind} ${n}`);
});

test('isLive: entries without a launch switch are always on', () => {
  assert.equal(isLive({ id: 'x' }), true);
  assert.equal(isLive({ id: 'x', launch: 'tasks' }), LAUNCHED.tasks);
  assert.equal(isLive({ id: 'x', launch: 'unknown' }), false);
});
