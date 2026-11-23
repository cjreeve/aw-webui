<template lang="pug">
section.mb-3(aria-label="Work hours")
  div.d-flex.flex-wrap.align-items-center
    strong.mr-2 {{ dayCount === 1 ? 'Work hours' : 'Weekly work hours' }}
    span.mr-3(data-testid="work-hours-total" aria-live="polite")
      | {{ workSeconds === null ? '—' : formatDuration(workSeconds) }}
    template(v-if="dayCount === 1 && trackedSeconds !== null")
      span.text-muted.small.mr-3(v-if="dailyOverride !== undefined")
        | Set manually · {{ formatDuration(trackedSeconds[0]) }} tracked
      button.btn.btn-outline-primary.btn-sm(
        v-if="!editing"
        type="button"
        @click="openEditor"
      ) {{ dailyOverride === undefined ? 'Set work hours' : 'Edit work hours' }}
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
    ) Use tracked time
    button.btn.btn-link.btn-sm(type="button" :disabled="saving" @click="editing = false") Cancel
  p.small.text-danger.mt-2.mb-0(v-if="error" role="alert") {{ error }}
</template>

<script lang="ts">
import Vue from 'vue';
import moment from 'moment';
import { activityQuery } from '~/queries';
import { getClient } from '~/util/awclient';
import { formatWorkDuration } from '~/util/time';
import { TimePeriod, timeperiodToStr } from '~/util/timeperiod';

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
      trackedSeconds: null as number[] | null,
      overrides: {} as Record<string, number>,
      loadGeneration: 0,
      editing: false,
      saving: false,
      hours: '8',
      minutes: '0',
      error: '',
    };
  },
  computed: {
    days(): { key: string; timeperiod: string }[] {
      return this.daysFrom(this.periodStart);
    },
    navigationDays(): { key: string; timeperiod: string }[][] {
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
    workSeconds(): number | null {
      return (
        this.trackedSeconds?.reduce(
          (total, seconds, index) => total + (this.overrides[this.days[index].key] ?? seconds),
          0
        ) ?? null
      );
    },
  },
  watch: {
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
  methods: {
    daysFrom(periodStart: string): { key: string; timeperiod: string }[] {
      const start = moment(periodStart);
      return Array.from({ length: this.dayCount }, (_, index) => {
        const day = start.clone().add(index, 'days');
        return {
          key: settingKey(this.host, day.format('YYYY-MM-DD')),
          timeperiod: timeperiodToStr({ start: day.format(), length: [1, 'day'] }),
        };
      });
    },
    formatDuration: formatWorkDuration,
    async load() {
      const generation = ++this.loadGeneration;
      const navigationDays = this.navigationDays;
      const days = [
        ...new Map([...this.days, ...navigationDays.flat()].map(day => [day.key, day])).values(),
      ];
      const client = getClient();
      this.trackedSeconds = null;
      this.$emit('report', null);
      this.error = '';
      try {
        const [{ data: settings }, { data: periods }] = await Promise.all([
          client.req.get('/0/settings'),
          client.req.post('/0/query/', {
            timeperiods: days.map(day => day.timeperiod),
            query: activityQuery([this.afkBucket]),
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
        this.overrides = overrides;
        const tracked = Object.fromEntries(
          days.map(({ key }, index) => [
            key,
            Math.floor(periods[index].reduce((total, event) => total + event.duration, 0)),
          ])
        );
        this.trackedSeconds = this.days.map(day => tracked[day.key]);
        const effective = day => overrides[day.key] ?? tracked[day.key];
        this.$emit('report', {
          start: this.periodStart,
          dayCount: this.dayCount,
          daily: this.days.map(day => ({
            seconds: effective(day),
            manual: overrides[day.key] !== undefined,
          })),
          navigation: navigationDays.map(group => ({
            seconds: group.reduce((sum, day) => sum + effective(day), 0),
            manual: group.some(day => overrides[day.key] !== undefined),
          })),
        });
      } catch {
        if (generation === this.loadGeneration) {
          this.error = 'Could not load work hours. Click Refresh to try again.';
        }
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
