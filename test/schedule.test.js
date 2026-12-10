// The Brand Schedule's checks: its own /signin redirect is healthy, a 200 is "site exposed", the API must answer 401.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate } from '../src/evaluate.js';
import { DEEP, GATE, GATED_HOSTS, WORKERS } from '../src/checks.js';

const gate = (id) => GATE.find((c) => c.id === id);

test('Brand Schedule: signed out → its own /signin is fine; an exposed page or API is critical', () => {
  const g = gate('gate:schedule');
  assert.equal(evaluateGate(g, { status: 302, location: '/signin?return=%2F' }).ok, true);
  assert.equal(evaluateGate(g, { status: 302, location: 'https://schedule.overyondrdev.com/signin?return=%2Ftable' }).ok, true);
  assert.equal(evaluateGate(g, { status: 302, location: 'https://evil.example/signin?return=x' }).ok, false);
  const exposed = evaluateGate(g, { status: 200 });
  assert.equal(exposed.ok, false);
  assert.equal(exposed.event, 'site_exposed');
  const api = gate('gate:schedule-api');
  assert.equal(evaluateGate(api, { status: 401 }).ok, true);
  assert.equal(evaluateGate(api, { status: 200 }).event, 'site_exposed');
  assert.equal(evaluateGate(gate('gate:staging-schedule'), { status: 302, location: '/signin?return=%2F' }).ok, true);
});

test('Brand Schedule: in the Access Bypass list, the Worker cards and the deep check', () => {
  assert.ok(GATED_HOSTS.some((h) => h === 'schedule.overyondrdev.com'));
  assert.ok(GATED_HOSTS.some((h) => h === 'staging-schedule.overyondrdev.com'));
  assert.ok(WORKERS.some((w) => w.worker === 'yondr-schedule'));
  assert.ok(WORKERS.find((w) => w.worker === 'yondr-schedule-staging').staging);
  assert.equal(DEEP.checks.find((c) => c.id === 'deep:schedule').token, 'SCHEDULE_OPS_HEALTH_TOKEN');
});
