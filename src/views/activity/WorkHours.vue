<template lang="pug">
section.mb-3(aria-label="Work hours")
  div.d-flex.flex-wrap.align-items-center
    strong.mr-2 {{ dayCount === 1 ? 'Work hours' : 'Weekly work hours' }}
    span.mr-3(data-testid="work-hours-total" :aria-live="timerRunning ? 'off' : 'polite'")
      | {{ workSeconds === null ? '—' : formatDuration(workSeconds) }}
    template(v-if="dayCount === 1 && report")
      span.text-muted.small.mr-3(v-if="dailyOverride !== undefined")
        | Set manually · {{ formatDuration(trackedDuration(days[0])) }} tracked
      button.btn.btn-outline-primary.btn-sm.mr-2(
        v-if="!editing"
        type="button"
        @click="openEditor"
      ) {{ dailyOverride === undefined ? 'Set work hours' : 'Edit work hours' }}
    button.btn.btn-sm.mr-2(
      v-if="report && today"
      :class="timerRunning ? 'btn-success' : 'btn-danger'"
      type="button"
      :disabled="saving"
      title="Pause counting both laptop activity and meeting time."
      @click="toggleTimer"
    ) {{ timerRunning ? 'Pause work' : 'Resume work' }}
    button.btn.btn-sm(
      v-if="report && today && timerRunning"
      :class="meetingRunning ? 'btn-info' : 'btn-outline-primary'"
      type="button"
      :aria-pressed="meetingRunning ? 'true' : 'false'"
      :disabled="saving"
      title="Meeting mode counts awake time while you are away from the keyboard."
      @click="changeTimer(meetingRunning ? 'end-meeting' : 'start-meeting')"
    ) {{ meetingRunning ? 'End meeting' : 'Start meeting' }}
  form.d-flex.flex-wrap.align-items-end.mt-2(v-if="editing" @submit.prevent="saveHours")
    label.mr-2.mb-0
      span.d-block.small Hours
      input.form-control.form-control-sm(
        v-model="hours"
        type="number"
        min="0"
        max="24"
        step="1"
        required
        :disabled="saving"
      )
    label.mr-2.mb-0
      span.d-block.small Minutes
      input.form-control.form-control-sm(
        v-model="minutes"
        type="number"
        min="0"
        max="59"
        step="1"
        required
        :disabled="saving"
      )
    button.btn.btn-primary.btn-sm.mr-2(type="submit" :disabled="saving") Save
    button.btn.btn-outline-secondary.btn-sm.mr-2(
      v-if="dailyOverride !== undefined"
      type="button"
      :disabled="saving"
      @click="saveOverride(null)"
    ) Use calculated time
    button.btn.btn-link.btn-sm(type="button" :disabled="saving" @click="editing = false") Cancel
  p.small.text-danger.mt-2.mb-0(v-if="error" role="alert") {{ error }}
  p.small.text-danger.mt-2.mb-0(v-if="sleepUnavailable && sessions.length" role="status")
    | Could not check Mac sleep. Work hours may include sleep time until the check succeeds.
</template>

<script lang="ts">
import Vue from 'vue';
import moment from 'moment';
import { activityQuery } from '~/queries';
import { getClient } from '~/util/awclient';
import { formatWorkDuration } from '~/util/time';
import { TimePeriod, timeperiodToStr } from '~/util/timeperiod';
import { readWorkSessions, WorkInterval, WorkSession, workTimerSeconds } from '~/util/workTimer';
import type { IEvent } from '~/util/interfaces';

type TimerAction = 'initialize' | 'pause' | 'resume' | 'start-meeting' | 'end-meeting';

function activeIntervals(events: IEvent[]): WorkInterval[] {
  return events.map(event => {
    const start = Date.parse(event.timestamp);
    return { start, end: start + event.duration * 1000 };
  });
}

interface WorkDay {
  key: string;
  timeperiod: string;
  start: number;
  end: number;
}

function settingKey(host: string, date: string): string {
  return `work-hours:${host}:${date}`;
}

export default Vue.extend({
  name: 'WorkHours',
  props: {
    host: { type: String, required: true },
    afkBucket: { type: String, required: true },
    periodStart: { type: String, required: true },
    dayCount: { type: Number, required: true },
    refreshGeneration: { type: Number, required: true },
    navigationPeriods: { type: Array as () => TimePeriod[], required: true },
  },
  data() {
    return {
      tracked: null as Record<string, WorkInterval[]> | null,
      trackingCheckAt: 0,
      trackingChecking: false,
      sessions: [] as WorkSession[],
      sleep: [] as WorkSession[],
      sleepUnavailable: false,
      sleepCheckAt: 0,
      sleepChecking: false,
      now: Date.now(),
      clock: null as number | null,
      timerChannel: null as BroadcastChannel | null,
      overrides: {} as Record<string, number>,
      loadGeneration: 0,
      loadedKey: '',
      editing: false,
      saving: false,
      hours: '8',
      minutes: '0',
      error: '',
    };
  },
  computed: {
    days(): WorkDay[] {
      return this.daysFrom(this.periodStart);
    },
    navigationDays(): WorkDay[][] {
      return this.navigationPeriods.map(period => this.daysFrom(period.start));
    },
    loadKey(): string {
      return JSON.stringify([
        this.days,
        this.navigationDays,
        this.afkBucket,
        this.refreshGeneration,
      ]);
    },
    dailyOverride(): number | undefined {
      return this.overrides[this.days[0].key];
    },
    timerKey(): string {
      return `work-timer:${this.host}`;
    },
    timerRunning(): boolean {
      return this.sessions[this.sessions.length - 1]?.end === null;
    },
    meetingRunning(): boolean {
      return this.timerRunning && this.sessions[this.sessions.length - 1]?.mode === 'meeting';
    },
    today(): WorkDay | undefined {
      return this.days.find(day => day.start <= this.now && this.now < day.end);
    },
    report() {
      const tracked = this.tracked;
      if (!tracked || this.loadedKey !== this.loadKey) return null;
      const dayHours = (day: WorkDay) => {
        const override = this.overrides[day.key];
        return {
          seconds: override ?? this.timerSeconds(day),
          manual:
            override !== undefined ||
            this.sessions.some(
              session =>
                session.mode === 'meeting' &&
                session.start < day.end &&
                (session.end ?? this.now) > day.start
            ),
        };
      };
      const daily = this.days.map(dayHours);
      return {
        start: this.periodStart,
        dayCount: this.dayCount,
        daily,
        navigation: this.navigationDays.map(group => {
          const values = group.map(dayHours);
          return {
            seconds: values.reduce((sum, day) => sum + day.seconds, 0),
            manual: values.some(day => day.manual),
          };
        }),
      };
    },
    workSeconds(): number | null {
      return this.report?.daily.reduce((total, day) => total + day.seconds, 0) ?? null;
    },
  },
  watch: {
    report(value) {
      this.$emit('report', value);
    },
    loadKey: {
      immediate: true,
      handler() {
        this.load();
      },
    },
    periodStart() {
      this.editing = false;
    },
  },
  mounted() {
    this.clock = window.setInterval(() => {
      const now = Date.now();
      if (this.sessions.length && (now - this.now > 5000 || now >= this.sleepCheckAt)) {
        void this.refreshSleep();
      }
      if (this.timerRunning && this.today && now >= this.trackingCheckAt) {
        void this.refreshTracking();
      }
      this.now = now;
    }, 1000);
    window.addEventListener('focus', this.refreshCurrentDay);
    if (typeof BroadcastChannel !== 'undefined') {
      this.timerChannel = new BroadcastChannel(this.timerKey);
      this.timerChannel.onmessage = () => this.load();
    }
  },
  beforeDestroy() {
    if (this.clock !== null) window.clearInterval(this.clock);
    window.removeEventListener('focus', this.refreshCurrentDay);
    this.timerChannel?.close();
  },
  methods: {
    daysFrom(periodStart: string): WorkDay[] {
      const start = moment(periodStart);
      return Array.from({ length: this.dayCount }, (_, index) => {
        const day = start.clone().add(index, 'days');
        return {
          key: settingKey(this.host, day.format('YYYY-MM-DD')),
          timeperiod: timeperiodToStr({ start: day.format(), length: [1, 'day'] }),
          start: day.valueOf(),
          end: day.clone().add(1, 'day').valueOf(),
        };
      });
    },
    formatDuration: formatWorkDuration,
    async load() {
      const generation = ++this.loadGeneration;
      const loadKey = this.loadKey;
      const navigationDays = this.navigationDays;
      const days = [
        ...new Map([...this.days, ...navigationDays.flat()].map(day => [day.key, day])).values(),
      ];
      const client = getClient();
      this.tracked = null;
      this.error = '';
      try {
        const [{ data: settings }, { data: periods }] = await Promise.all([
          client.req.get('/0/settings'),
          client.req.post('/0/query/', {
            timeperiods: days.map(day => day.timeperiod),
            query: activityQuery([this.afkBucket], false),
          }),
        ]);
        if (generation !== this.loadGeneration) return;

        const overrides = {};
        for (const { key } of days) {
          const seconds = settings[key]?.seconds;
          if (Number.isInteger(seconds) && seconds >= 0 && seconds <= 86400) {
            overrides[key] = seconds;
          }
        }
        this.now = Date.now();
        let sessions = readWorkSessions(settings[this.timerKey]);
        if (sessions.length === 0 && this.today) {
          sessions = await this.updateTimer('initialize');
          if (generation !== this.loadGeneration) return;
        }
        if (sessions.length) await this.refreshSleep();
        if (generation !== this.loadGeneration) return;
        this.overrides = overrides;
        this.sessions = sessions;
        this.tracked = Object.fromEntries(
          days.map(({ key }, index) => [key, activeIntervals(periods[index])])
        );
        this.trackingCheckAt = Date.now() + 15_000;
        this.loadedKey = loadKey;
      } catch {
        if (generation === this.loadGeneration) {
          this.error = 'Could not load work hours. Click Refresh to try again.';
        }
      }
    },
    async refreshSleep() {
      if (this.sleepChecking || Date.now() < this.sleepCheckAt - 20_000) return;
      this.sleepChecking = true;
      try {
        const response = await fetch('/work-hours/sleep', { cache: 'no-store' });
        // The ordinary standalone ActivityWatch server has no Mac sleep reader.
        if (response.status === 404) return;
        if (!response.ok) throw new Error('Sleep history request failed');
        const sleep = readWorkSessions({ sessions: await response.json() });
        if (JSON.stringify(sleep) !== JSON.stringify(this.sleep)) this.sleep = sleep;
        this.sleepUnavailable = false;
      } catch {
        this.sleepUnavailable = true;
      } finally {
        this.sleepCheckAt = Date.now() + 30_000;
        this.sleepChecking = false;
      }
    },
    refreshCurrentDay() {
      void this.refreshSleep();
      if (this.timerRunning) void this.refreshTracking();
    },
    async refreshTracking() {
      const today = this.today;
      if (!today || !this.tracked || this.trackingChecking) return;

      const generation = this.loadGeneration;
      this.trackingChecking = true;
      try {
        const {
          data: [events],
        } = await getClient().req.post('/0/query/', {
          timeperiods: [today.timeperiod],
          query: activityQuery([this.afkBucket], false),
        });
        if (generation === this.loadGeneration && this.tracked) {
          this.$set(this.tracked, today.key, activeIntervals(events));
        }
      } catch {
        // Keep the last successful snapshot and retry at the next interval.
      } finally {
        this.trackingCheckAt = Date.now() + 15_000;
        this.trackingChecking = false;
      }
    },
    trackedDuration(day: WorkDay): number {
      return Math.floor(
        (this.tracked?.[day.key] ?? []).reduce(
          (sum, interval) => sum + interval.end - interval.start,
          0
        ) / 1000
      );
    },
    timerSeconds(day: WorkDay): number {
      return workTimerSeconds(
        this.sessions,
        day.start,
        day.end,
        this.meetingRunning ? this.now : Date.now(),
        this.sleep,
        this.tracked?.[day.key] ?? []
      );
    },
    async updateTimer(action: TimerAction): Promise<WorkSession[]> {
      const client = getClient();
      const url = '/0/settings/' + encodeURIComponent(this.timerKey);
      // Re-read inside the lock so simultaneous opens create only one initial
      // session, and stale button clicks cannot reverse another tab's action.
      const update = async () => {
        const { data } = await client.req.get(url);
        const sessions = readWorkSessions(data);
        const current = sessions[sessions.length - 1];
        const running = current?.end === null;
        if (
          (action === 'initialize' && sessions.length > 0) ||
          (action === 'pause' && !running) ||
          (action === 'resume' && running) ||
          (action === 'start-meeting' && (!running || current.mode === 'meeting')) ||
          (action === 'end-meeting' && (!running || current.mode !== 'meeting'))
        ) {
          return sessions;
        }

        const now = Math.max(current?.end ?? current?.start ?? 0, Date.now());
        if (running) current.end = now;
        if (action !== 'pause') {
          sessions.push({
            start: now,
            end: null,
            mode: action === 'start-meeting' ? 'meeting' : 'activity',
          });
        }
        await client.req.post(url, { sessions });
        return sessions;
      };
      return navigator.locks ? navigator.locks.request(this.timerKey, update) : update();
    },
    toggleTimer() {
      return this.changeTimer(this.timerRunning ? 'pause' : 'resume');
    },
    async changeTimer(action: TimerAction) {
      if (this.saving || !this.today) return;

      this.saving = true;
      this.error = '';
      try {
        this.sessions = await this.updateTimer(action);
        void this.refreshTracking();
        this.now = Date.now();
        this.timerChannel?.postMessage(null);
      } catch {
        this.error = 'Could not update the work timer. Try again.';
      } finally {
        this.saving = false;
      }
    },
    openEditor() {
      const seconds = this.dailyOverride ?? 8 * 3600;
      this.hours = String(Math.floor(seconds / 3600));
      this.minutes = String(Math.floor((seconds % 3600) / 60));
      this.error = '';
      this.editing = true;
    },
    async saveHours() {
      const hours = Number(this.hours);
      const minutes = Number(this.minutes);
      const seconds = hours * 3600 + minutes * 60;
      if (
        this.hours === '' ||
        this.minutes === '' ||
        !Number.isInteger(hours) ||
        !Number.isInteger(minutes) ||
        hours < 0 ||
        minutes < 0 ||
        minutes >= 60 ||
        seconds > 86400
      ) {
        this.error = 'Enter a time from 0 hours to 24 hours.';
        return;
      }
      await this.saveOverride(seconds);
    },
    async saveOverride(seconds: number | null) {
      if (this.saving) return;
      const { key } = this.days[0];
      this.saving = true;
      this.error = '';
      try {
        await getClient().req.post(
          '/0/settings/' + encodeURIComponent(key),
          { seconds },
          {
            headers: { 'Content-Type': 'application/json' },
          }
        );
        if (key === this.days[0].key) this.editing = false;
        await this.load();
      } catch {
        this.error = 'Could not save work hours. Try again.';
      } finally {
        this.saving = false;
      }
    },
  },
});
</script>
