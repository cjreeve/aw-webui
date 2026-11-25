export interface WorkInterval {
  start: number;
  end: number;
}

export interface WorkSession {
  start: number;
  end: number | null;
  mode?: 'activity' | 'meeting';
}

export function readWorkSessions(value: unknown): WorkSession[] {
  const sessions = (value as { sessions?: unknown })?.sessions;
  if (!Array.isArray(sessions)) return [];
  return sessions.filter(
    session =>
      Number.isSafeInteger(session?.start) &&
      (session.end === null || (Number.isSafeInteger(session.end) && session.end >= session.start))
  );
}

function awakeMilliseconds(start: number, end: number, sleep: WorkSession[], now: number) {
  if (end <= start) return 0;
  let duration = end - start;
  for (const interval of sleep) {
    if (interval.start >= end) break;
    const overlap = Math.min(end, interval.end ?? now) - Math.max(start, interval.start);
    duration -= Math.max(0, overlap);
  }
  return Math.max(0, duration);
}

function activeMilliseconds(
  active: WorkInterval[],
  start: number,
  end: number,
  sleep: WorkSession[],
  now: number
) {
  return active.reduce(
    (total, interval) =>
      total +
      awakeMilliseconds(Math.max(start, interval.start), Math.min(end, interval.end), sleep, now),
    0
  );
}

export function workTimerSeconds(
  sessions: WorkSession[],
  dayStart: number,
  dayEnd: number,
  now: number,
  sleep: WorkSession[],
  active: WorkInterval[]
): number {
  const firstStart = sessions[0]?.start ?? Infinity;
  // Automatic activity before the timer was introduced remains part of the total.
  let milliseconds = activeMilliseconds(
    active,
    dayStart,
    Math.min(firstStart, dayEnd, now),
    sleep,
    now
  );
  for (const session of sessions) {
    const start = Math.max(session.start, dayStart);
    const end = Math.min(session.end ?? now, dayEnd, now);
    if (start >= end) continue;
    milliseconds +=
      session.mode === 'meeting'
        ? awakeMilliseconds(start, end, sleep, now)
        : activeMilliseconds(active, start, end, sleep, now);
  }
  return Math.floor(milliseconds / 1000);
}
