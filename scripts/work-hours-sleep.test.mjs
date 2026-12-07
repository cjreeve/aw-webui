import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macSleepHistory, readPowerEvents, sleepIntervals } from './work-hours-sleep.mjs';

const sleep = '2026-11-24 18:43:28 +0000 Sleep  Entering Sleep state due to Software Sleep';
const darkWake = '2026-11-25 05:01:22 +0000 DarkWake  DarkWake from Deep Idle';
const maintenance =
  '2026-11-25 05:02:07 +0000 Sleep  Entering Sleep state due to Maintenance Sleep';
const wake = '2026-11-25 09:35:55 +0000 Wake  Wake from Deep Idle';
const fullWake = '2026-11-25 09:35:55 +0000 Wake  DarkWake to FullWake from Deep Idle';
const start = Date.parse('2026-11-24T18:43:28Z');
const end = Date.parse('2026-11-25T09:35:55Z');

test('dark wakes do not interrupt a sleep interval', () => {
  const events = readPowerEvents([sleep, darkWake, maintenance, wake].join('\n'));
  assert.deepEqual(sleepIntervals(events), [{ start, end }]);
  assert.deepEqual(sleepIntervals(events.slice(0, -1)), [{ start, end: null }]);
});

test('a promotion from dark wake to full wake ends sleep', () => {
  const events = readPowerEvents([sleep, darkWake, maintenance, fullWake].join('\n'));
  assert.deepEqual(sleepIntervals(events), [{ start, end }]);
});

test('a cached sleep start survives restart and a rotated power log', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'work-hours-sleep-'));
  try {
    const cacheFile = join(temp, 'power-events.json');
    const first = macSleepHistory({ cacheFile, loadLog: async () => sleep });
    assert.deepEqual(await first(), [{ start, end: null }]);
    const second = macSleepHistory({ cacheFile, loadLog: async () => fullWake });
    assert.deepEqual(await second(), [{ start, end }]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
