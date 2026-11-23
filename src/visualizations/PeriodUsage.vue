<template lang="pug">
svg
</template>

<style scoped lang="scss">
@import '../style/globals';

svg {
  width: 100%;
  height: 40pt;
  border: 1px solid $lightBorderColor;
  border-radius: 0.5em;
}
</style>

<script lang="ts">
// NOTE: This is just a Vue.js component wrapper for periodusage.ts
//       Code should generally go in the framework-independent file.

import periodusage from './periodusage';

export default {
  name: 'aw-periodusage',
  props: {
    periodusage_arr: {
      type: Array,
      default: () => [],
    },
    workHours: { type: Array, default: null },
  },
  watch: {
    periodusage_arr: 'updateChart',
    workHours: 'updateChart',
  },
  mounted: function () {
    periodusage.create(this.$el);
    this.updateChart();
  },
  methods: {
    updateChart() {
      periodusage.update(
        this.$el,
        this.periodusage_arr,
        this.onPeriodClicked,
        { noData: this.$t('visualizations.noData'), today: this.$t('common.today') },
        this.workHours
      );
    },
    onPeriodClicked: function (period) {
      this.$emit('update', period);
    },
  },
};
</script>
