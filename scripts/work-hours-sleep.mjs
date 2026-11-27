import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const eventPattern =
  /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d{4})\s+(Sleep|Wake)\s+(Entering Sleep state|(?:DarkWake to Full)?Wake from)\b/gm;

export function readPowerEvents(log) {
  return Array.from(log.matchAll(eventPattern), ([, date, time, zone, kind]) => ({
    time: Date.parse(`${date}T${time}${zone}`),
    sleeping: kind === 'Sleep',
  })).filter(event => Number.isFinite(event.time));
}

export function sleepIntervals(events) {
  const intervals = [];
  let start = null;
  for (const { time, sleeping } of events) {
    if (sleeping) {
      start ??= time;
    } else if (start !== null) {
      if (time > start) intervals.push({ start, end: time });
      start = null;
    }
  }
  if (start !== null) intervals.push({ start, end: null });
  return intervals;
}

export function macSleepHistory({
  cacheFile = join(
    homedir(),
    'Library',
    'Application Support',
    'ActivityWatch Work Hours',
    'power-events.json'
  ),
  loadLog = async () =>
    (
      await run('/usr/bin/pmset', ['-g', 'log'], {
        timeout: 8000,
        maxBuffer: 32 * 1024 * 1024,
      })
    ).stdout,
} = {}) {
  let history;
  let snapshot;
  let expires = 0;
  let pending = null;
  return async function readSleep() {
    if (Date.now() < expires) return snapshot;
    if (!pending) {
      pending = (async () => {
        history ??= await readFile(cacheFile, 'utf8').then(JSON.parse, error => {
          if (error.code === 'ENOENT') return [];
          throw error;
        });
        const records = readPowerEvents(await loadLog());
        if (!records.length) throw new Error('No macOS sleep and wake transitions were found');
        // Keep previously observed transitions when macOS rotates its power logs.
        const events = [
          ...new Map(
            [...history, ...records].map(event => [`${event.time}:${event.sleeping}`, event])
          ).values(),
        ].sort((a, b) => a.time - b.time);
        if (events.length !== history.length) {
          await mkdir(dirname(cacheFile), { recursive: true, mode: 0o700 });
          const temp = `${cacheFile}.${process.pid}.tmp`;
          await writeFile(temp, JSON.stringify(events), { mode: 0o600 });
          await rename(temp, cacheFile);
        }
        history = events;
        snapshot = sleepIntervals(history);
        expires = Date.now() + 15_000;
        return snapshot;
      })().finally(() => {
        pending = null;
      });
    }
    return pending;
  };
}
