import { readWorkSessions, workTimerSeconds, WorkSession } from '~/util/workTimer';

const at = (time: string) => Date.parse(time + 'Z');
const start = at('2026-11-25T04:00');
const end = at('2026-11-26T04:00');
const now = at('2026-11-25T13:30');

test('keeps existing activity before enabling the timer and excludes idle and manual pauses', () => {
  const active = [
    { start: at('2026-11-25T09:00'), end: at('2026-11-25T11:00') },
    { start: at('2026-11-25T13:00'), end: now },
  ];
  const sessions = [
    { start: at('2026-11-25T10:00'), end: at('2026-11-25T10:30') },
    { start: at('2026-11-25T10:45'), end: null },
  ];

  expect(workTimerSeconds([], start, end, now, [], active)).toBe(150 * 60);
  expect(workTimerSeconds(sessions, start, end, now, [], active)).toBe(135 * 60);
});

test('counts awake meeting time once and returns to activity mode after the meeting', () => {
  const active = [
    { start: at('2026-11-25T09:00'), end: at('2026-11-25T09:45') },
    { start: at('2026-11-25T13:00'), end: now },
  ];
  const sessions: WorkSession[] = [
    { start: at('2026-11-25T09:00'), end: at('2026-11-25T09:30') },
    { start: at('2026-11-25T09:30'), end: at('2026-11-25T10:00'), mode: 'meeting' },
    { start: at('2026-11-25T10:00'), end: null, mode: 'activity' },
  ];
  const sleep = [{ start: at('2026-11-25T09:45'), end: at('2026-11-25T09:55') }];

  expect(workTimerSeconds(sessions, start, end, now, sleep, active)).toBe(80 * 60);
});

test('allocates only awake meeting time across a day boundary', () => {
  const sessions: WorkSession[] = [{ start: at('2026-11-24T18:00'), end: null, mode: 'meeting' }];
  const sleep = [{ start: at('2026-11-24T18:43'), end: at('2026-11-25T09:35') }];
  const morning = at('2026-11-25T10:24');

  expect(workTimerSeconds(sessions, at('2026-11-24T04:00'), start, morning, sleep, [])).toBe(
    43 * 60
  );
  expect(workTimerSeconds(sessions, start, end, morning, sleep, [])).toBe(49 * 60);
});

test('counts no laptop activity on a day that is paused throughout', () => {
  const sessions = [{ start: at('2026-11-24T09:00'), end: at('2026-11-24T18:00') }];
  const active = [{ start: at('2026-11-25T09:00'), end: now }];

  expect(workTimerSeconds(sessions, start, end, now, [], active)).toBe(0);
});

test('reads valid sessions and treats missing settings as empty', () => {
  const session = { start: at('2026-11-25T09:00'), end: null };

  expect(readWorkSessions(null)).toEqual([]);
  expect(readWorkSessions({ sessions: [null, { start: 10, end: 5 }, session] })).toEqual([session]);
});
