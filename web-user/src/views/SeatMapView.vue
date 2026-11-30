<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { createOrder, getPerformance, getSeatRecommendations, getSeats } from '../api';
import { session } from '../auth';
import { dateParts, money } from '../format';
import { connectRealtime } from '../realtime';
import { createLiveRefresh } from '../liveRefresh';

const pendingSeatsKey = 'cityuhk-events-hub.pendingSeats';
const oldPendingSeatsKey = 'stagepass.pendingSeats';

const route = useRoute();
const router = useRouter();
const performance = ref(null);
const seatMap = ref(null);
const loading = ref(true);
const error = ref('');
const actionError = ref('');
const busy = ref(false);
const selected = ref([]);
const retryReservation = ref(null);
const retrySelectionKey = () => 'cityuhk-events-hub.reservation:' + session.user?.user_id + ':' + route.params.id;
function retainReservation(value) {
  retryReservation.value = value;
  try { if (value) sessionStorage.setItem(retrySelectionKey(), JSON.stringify(value)); else sessionStorage.removeItem(retrySelectionKey()); } catch { /* memory fallback */ }
}
const lastUpdated = ref('');
const recommendParty = ref(2);
const recommendRegion = ref('');
const recommendBudget = ref('');
const recommendations = ref([]);
const recommendMessage = ref('');
const recommendError = ref('');
const finding = ref(false);

const live = createLiveRefresh(() => load(true));
watch(busy, (value) => {
  if (value) live.pause();
  else live.resume();
});

function isSeatEvent(msg) {
  const current = String(route.params.id);
  if (msg.performance_id !== undefined && msg.performance_id !== null) {
    return String(msg.performance_id) === current;
  }
  const path = String(msg.path || '');
  return path.startsWith(`/performances/${current}`)
    || path.startsWith(`/admin/performances/${current}`);
}
let stopRealtime = null;

const selectedSeats = computed(() =>
  (seatMap.value?.seats || []).filter((s) => selected.value.includes(s.session_seat_id))
);
const total = computed(() => selectedSeats.value.reduce((sum, s) => sum + Number(s.price_cents || 0), 0));
const totalLabel = computed(() => money(total.value, performance.value?.currency || 'HKD'));
const maxSeats = computed(() => performance.value?.purchase_limit || 4);
const when = computed(() => (performance.value ? dateParts(performance.value.starts_at) : null));

const ROW_PITCH = 20;
const SEAT_PITCH = 17;
const BLOCK_PAD = 0;
// Adjacent blocks alternate warm/cool hues, so every zone stays distinct at seat size.
const ZONE_COLORS = Object.freeze({
  A: '#C8102E', // stalls front centre - theatre red
  B: '#0369A1', // stalls mid centre - deep sky
  C: '#A16207', // stalls rear centre - dark gold
  D: '#6D28D9', // stalls left wing - violet
  E: '#15803D', // stalls right wing - green
  F: '#C2410C', // balcony front centre - burnt orange
  G: '#3730A3', // balcony mid centre - indigo
  H: '#65A30D', // balcony rear centre - lime
  I: '#DB2777', // balcony left wing - pink
  J: '#0F766E', // balcony right wing - teal
  K: '#78350F', // upper circle rear centre - dark brown
  L: '#0891B2', // upper circle left wing - cyan
  M: '#A21CAF', // upper circle right wing - magenta
});
const zoneColor = (region) => ZONE_COLORS[String(region || '').trim().charAt(0).toUpperCase()] || '#6B7280';

const levels = computed(() => {
  const allSeats = seatMap.value?.seats || [];
  const present = new Set(allSeats.map((s) => Number(s.level || 1)));
  const fromLayout = (seatMap.value?.layout?.levels || [])
    .map((lvl) => ({ ...lvl, level: Number(lvl.level) }))
    .filter((lvl) => present.has(lvl.level))
    .sort((a, b) => a.level - b.level);
  if (fromLayout.length) return fromLayout;

  // Fallback for a venue that has no structured layout yet: one flat level.
  const regions = [...new Set(allSeats.map((s) => s.region))].sort();
  return [{
    level: 1,
    name: 'Auditorium',
    max_cols: 0,
    sections: regions.map((region) => ({
      region,
      code: region,
      name: region,
      group: 'center',
      row_start: 1,
    })),
  }];
});

const activeLevelNumber = ref(1);
watch(levels, (list) => {
  if (!list.some((lvl) => lvl.level === activeLevelNumber.value)) {
    activeLevelNumber.value = list[0] ? list[0].level : 1;
  }
}, { immediate: true });

const activeLevel = computed(() =>
  levels.value.find((lvl) => lvl.level === activeLevelNumber.value) || levels.value[0] || null
);

const seatsByRegion = computed(() => {
  const map = new Map();
  for (const seat of seatMap.value?.seats || []) {
    if (!map.has(seat.region)) map.set(seat.region, []);
    map.get(seat.region).push(seat);
  }
  return map;
});

function buildSection(section) {
  const seats = seatsByRegion.value.get(section.region) || [];
  if (!seats.length) return null;
  const byRow = new Map();
  for (const seat of seats) {
    if (!byRow.has(seat.row_no)) byRow.set(seat.row_no, []);
    byRow.get(seat.row_no).push(seat);
  }
  const rows = [...byRow.entries()]
    .map(([rowNo, rowSeats]) => ({
      row_no: rowNo,
      seats: rowSeats.sort((a, b) => Number(a.seat_no) - Number(b.seat_no)),
    }))
    .sort((a, b) => Number(a.row_no) - Number(b.row_no));
  return {
    ...section,
    rows,
    seats: seats.length,
    row_start: Number(section.row_start) || Number(rows[0]?.row_no) || 1,
    seat_count: Math.max(...rows.map((r) => r.seats.length)),
    price: Math.min(...seats.map((s) => Number(s.price_cents || 0))),
    level: activeLevel.value?.level || 1,
  };
}

const zones = computed(() => {
  const grouped = { left: [], center: [], right: [] };
  for (const section of activeLevel.value?.sections || []) {
    const view = buildSection(section);
    if (!view) continue;
    const group = ['left', 'right'].includes(section.group) ? section.group : 'center';
    grouped[group].push(view);
  }
  return grouped;
});

const planRows = computed(() => {
  const all = [...zones.value.left, ...zones.value.center, ...zones.value.right];
  return Math.max(1, ...all.map((s) => s.row_start + s.rows.length - 1));
});

const zoneWidth = (list) => Math.max(0, ...list.map((s) => s.seat_count * SEAT_PITCH + BLOCK_PAD));

const centerWidth = computed(() => zoneWidth(zones.value.center));
function maxSeatsPerRow(region) {
  const counts = new Map();
  for (const seat of seatsByRegion.value.get(region) || []) {
    counts.set(seat.row_no, (counts.get(seat.row_no) || 0) + 1);
  }
  return Math.max(0, ...counts.values());
}
function levelZoneWidth(level, group) {
  const sections = (level.sections || []).filter((s) =>
    group === 'center' ? !['left', 'right'].includes(s.group) : s.group === group
  );
  return Math.max(0, ...sections.map((s) => (Number(s.seats) || maxSeatsPerRow(s.region)) * SEAT_PITCH + BLOCK_PAD));
}
// Keep the plan (and therefore the stage) the same physical width on every level
// and every performance in a venue: balconies are narrower, the building is not.
const planWidth = computed(() => {
  const venueLevelList = seatMap.value?.layout?.levels || [];
  const pool = venueLevelList.length ? venueLevelList : levels.value;
  const widths = pool.map(
    (level) => levelZoneWidth(level, 'left') + levelZoneWidth(level, 'center') + levelZoneWidth(level, 'right') + 80
  );
  return Math.max(0, ...widths)
    || zoneWidth(zones.value.left) + centerWidth.value + zoneWidth(zones.value.right) + 80;
});
const planHeight = computed(() => planRows.value * ROW_PITCH);
const planEl = ref(null);
const hoveredRow = ref(null);
const rowBandWidth = ref(0);

function measureRowBand() {
  const el = planEl.value;
  if (!el) {
    rowBandWidth.value = 0;
    return;
  }
  const planLeft = el.getBoundingClientRect().left;
  let right = 0;
  el.querySelectorAll('.seat').forEach((seat) => {
    const rect = seat.getBoundingClientRect();
    if (rect.width) right = Math.max(right, rect.right - planLeft);
  });
  rowBandWidth.value = right ? Math.ceil(right) : 0;
}

function onPlanMove(event) {
  if (!planRows.value) return;
  const rect = event.currentTarget.getBoundingClientRect();
  const row = Math.floor((event.clientY - rect.top) / ROW_PITCH) + 1;
  hoveredRow.value = row >= 1 && row <= planRows.value ? row : null;
}

function clearHoveredRow() {
  hoveredRow.value = null;
}

watch([activeLevelNumber, planRows], () => {
  clearHoveredRow();
  nextTick(measureRowBand);
});

const stage = computed(() => seatMap.value?.layout?.stage || {});
const stageWidth = computed(() => `${Math.round(Math.min(Number(stage.value.width) || 0.5, 0.72) * 100)}%`);
const stageShift = computed(() => `${(Number(stage.value.offset) || 0) * 100}%`);

function blockTop(section) {
  return (section.row_start - 1) * ROW_PITCH;
}
const soldOut = computed(() => !seatMap.value?.seats?.some((s) => s.status === 'AVAILABLE'));
const regionOptions = computed(() =>
  [...new Set((seatMap.value?.seats || []).map((s) => s.region))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
);
const regionChoices = computed(() =>
  (seatMap.value?.seats || [])
    .reduce((list, seat) => {
      if (!list.some((item) => item.value === seat.region)) {
        list.push({
          value: seat.region,
          label: `L${seat.level} · ${seat.section} ${seat.section_name || ''}`.trim(),
        });
      }
      return list;
    }, [])
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
);
const activeRegionChoices = computed(() =>
  regionChoices.value.filter((choice) => {
    const seat = (seatMap.value?.seats || []).find((s) => s.region === choice.value);
    return seat && Number(seat.level) === activeLevelNumber.value;
  })
);
watch(activeLevelNumber, () => {
  if (!activeRegionChoices.value.some((choice) => choice.value === recommendRegion.value)) {
    recommendRegion.value = activeRegionChoices.value[0]?.value || '';
  }
});
const venueLevels = computed(() => seatMap.value?.layout?.levels || []);
const activeSections = computed(() => [
  ...zones.value.center,
  ...zones.value.left,
  ...zones.value.right,
]);
function levelSeatCount(level) {
  return (seatMap.value?.seats || []).filter((s) => Number(s.level) === level.level).length;
}

async function load(silent = false) {
  if (!silent) {
    loading.value = true;
    error.value = '';
  }
  try {
    const [perf, map] = await Promise.all([
      getPerformance(route.params.id),
      getSeats(route.params.id),
    ]);
    performance.value = perf;
    seatMap.value = map;
    const available = new Set(
      map.seats.filter((s) => s.status === 'AVAILABLE').map((s) => s.session_seat_id)
    );
    if (!retryReservation.value) {
      try { retryReservation.value = JSON.parse(sessionStorage.getItem(retrySelectionKey()) || 'null'); } catch { /* storage unavailable */ }
    }
    selected.value = retryReservation.value?.seatIds || selected.value.filter((id) => available.has(id));
    if (!recommendRegion.value || !regionOptions.value.includes(recommendRegion.value)) {
      recommendRegion.value = regionOptions.value[0] || '';
    }
    if (
      recommendations.value.length &&
      recommendations.value.some((rec) =>
        rec.seats.some((seat) => !available.has(seat.session_seat_id))
      )
    ) {
      recommendations.value = [];
      recommendMessage.value = 'Availability changed. Find seats together again.';
    }
    const pending = sessionStorage.getItem(pendingSeatsKey) ?? sessionStorage.getItem(oldPendingSeatsKey);
    if (pending) {
      try {
        const parsed = JSON.parse(pending);
        if (String(parsed.performanceId) === String(route.params.id)) {
          selected.value = (parsed.seatIds || []).filter((id) => available.has(id));
        }
      } catch {
        // ignore malformed hand-off
      }
      sessionStorage.removeItem(pendingSeatsKey);
      sessionStorage.removeItem(oldPendingSeatsKey);
    }
    lastUpdated.value = new Date().toLocaleTimeString();
  } catch (err) {
    error.value = err.message || 'Could not load this performance.';
  } finally {
    if (!silent) loading.value = false;
  }
}

onMounted(async () => {
  window.addEventListener('resize', measureRowBand);
  await load();
  nextTick(measureRowBand);
  stopRealtime = connectRealtime((msg) => {
    if (isSeatEvent(msg)) live.push();
  });
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', measureRowBand);
  stopRealtime?.();
  live.stop();
});

function toggleSeat(seat) {
  actionError.value = '';
  if (retryReservation.value) { actionError.value = 'Retry the previous reservation to confirm its result before changing seats.'; return; }
  if (seat.status !== 'AVAILABLE') return;
  const id = seat.session_seat_id;
  const index = selected.value.indexOf(id);
  if (index >= 0) {
    selected.value.splice(index, 1);
    return;
  }
  if (selected.value.length >= maxSeats.value) {
    actionError.value = `You can reserve up to ${maxSeats.value} seats in one order.`;
    return;
  }
  selected.value.push(id);
}

function isSelected(seat) {
  return selected.value.includes(seat.session_seat_id);
}

function budgetInCents() {
  const raw = String(recommendBudget.value ?? '').trim();
  if (!raw) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw new Error('Enter a budget in HKD with at most two decimal places, or leave it blank.');
  }
  const cents = Math.round(Number(raw) * 100);
  if (!Number.isInteger(cents) || cents < 1) {
    throw new Error('Budget must be greater than zero, or leave it blank.');
  }
  return cents;
}

async function findTogether() {
  recommendError.value = '';
  recommendMessage.value = '';
  recommendations.value = [];
  const party = Number(recommendParty.value);
  if (!Number.isInteger(party) || party < 2 || party > 4) {
    recommendError.value = 'Choose 2 to 4 people.';
    return;
  }
  if (!recommendRegion.value) {
    recommendError.value = 'Choose a region first.';
    return;
  }
  let budgetCents;
  try {
    budgetCents = budgetInCents();
  } catch (err) {
    recommendError.value = err.message;
    return;
  }

  finding.value = true;
  try {
    const data = await getSeatRecommendations(Number(route.params.id), {
      partySize: party,
      region: recommendRegion.value,
      budgetCents,
      limit: 3,
    });
    recommendations.value = data.recommendations || [];
    if (!recommendations.value.length) {
      recommendMessage.value = budgetCents
        ? 'No adjacent block fits that budget. Recommendations never split a block or raise the budget.'
        : 'No adjacent block is available in this region right now.';
    }
  } catch (err) {
    if (err.code === 'SALE_CLOSED') {
      recommendError.value = 'Ticket sales for this performance have closed.';
    } else {
      recommendError.value = err.message || 'Could not look for adjacent seats.';
    }
  } finally {
    finding.value = false;
  }
}

function selectRecommendation(rec) {
  recommendError.value = '';
  const current = new Map((seatMap.value?.seats || []).map((s) => [s.session_seat_id, s]));
  const unavailable = rec.seats.filter(
    (seat) => current.get(seat.session_seat_id)?.status !== 'AVAILABLE'
  );
  if (unavailable.length) {
    recommendError.value = 'One of those seats was just taken. Refresh the map and search again.';
    recommendations.value = [];
    load();
    return;
  }
  selected.value = rec.seats.map((seat) => seat.session_seat_id);
  recommendMessage.value = 'Selected. These seats are not held until you press Reserve seats.';
}

async function reserve() {
  actionError.value = '';
  if (!selected.value.length) {
    actionError.value = 'Choose at least one seat first.';
    return;
  }
  if (!session.token) {
    sessionStorage.setItem(
      pendingSeatsKey,
      JSON.stringify({ performanceId: route.params.id, seatIds: selected.value })
    );
    router.push({ path: '/login', query: { redirect: route.fullPath } });
    return;
  }
  busy.value = true;
  try {
    retainReservation({ seatIds: [...selected.value] });
    const order = await createOrder(Number(route.params.id), retryReservation.value.seatIds);
    retainReservation(null);
    router.push(`/orders/${order.order_id}`);
  } catch (err) {
    const uncertain = !err.status || err.status >= 500;
    if (!uncertain) retainReservation(null);
    if (uncertain) {
      actionError.value = 'The reservation result is unknown. Retry to retrieve the original result; your request is saved in this tab.';
    } else if (err.code === 'SEAT_UNAVAILABLE') {
      actionError.value = 'Another guest just took one of those seats. Refresh the map and try again.';
      await load();
    } else if (err.code === 'LIMIT_EXCEEDED') {
      actionError.value = err.details?.existing_order_id
        ? 'You already have a pending order for this performance. Finish or cancel it before booking again.'
        : `You can reserve up to ${maxSeats.value} seats per order.`;
    } else if (err.code === 'SALE_CLOSED') {
      actionError.value = 'Ticket sales for this performance have closed.';
    } else {
      actionError.value = err.message || 'Could not reserve these seats.';
    }
  } finally {
    busy.value = false;
  }
}

function clearSelection() {
  if (retryReservation.value) return;
  selected.value = [];
}
</script>

<template>
  <div class="wrap">
    <div class="page-head">
      <div>
        <RouterLink v-if="performance" :to="`/events/${performance.event_id}`" class="backlink">← Back to production</RouterLink>
        <div v-if="when" class="eyebrow">{{ when.weekday }} · {{ when.day }} {{ when.month }} · {{ when.time }}</div>
        <h1>{{ performance ? performance.event_name : 'Seat map' }}</h1>
        <p v-if="performance">{{ performance.venue.name }} · Reserved seating</p>
      </div>
      <div v-if="performance" class="toolbar">
        <span class="chip">{{ performance.seat_counts.available }} available</span>
        <span class="chip">{{ performance.currency }}</span>
        <span class="chip" title="Seats refresh automatically when another visitor books or releases a seat">● Live</span>
      </div>
    </div>

    <p v-if="lastUpdated" class="muted small" style="margin: -8px 0 16px">Last updated {{ lastUpdated }}</p>

    <div v-if="loading" class="loading"><div class="spinner"></div>Loading seat map…</div>
    <div v-else-if="error" class="notice notice-error">{{ error }}</div>

    <div v-else class="seat-layout fade-in">
      <section class="panel panel-pad">
        <div class="section-head" style="margin-bottom: 16px">
          <div>
            <h2 style="font-size: 24px">Auditorium plan</h2>
          </div>
          <button class="btn btn-outline btn-sm" type="button" @click="load">Refresh</button>
        </div>

        <div class="level-bar">
          <div class="level-tabs" role="tablist" aria-label="Auditorium levels">
            <button
              v-for="lvl in levels"
              :key="lvl.level"
              type="button"
              role="tab"
              class="level-tab"
              :class="{ active: lvl.level === activeLevelNumber }"
              :aria-selected="lvl.level === activeLevelNumber"
              @click="activeLevelNumber = lvl.level"
            >
              <span class="lvl-n">Level {{ lvl.level }}</span>
              <span class="lvl-name">{{ lvl.name }}</span>
              <span class="lvl-count">{{ levelSeatCount(lvl) }} seats</span>
            </button>
          </div>
          <p v-if="venueLevels.length > levels.length" class="map-note">
            This performance opens {{ levels.map((l) => `Level ${l.level}`).join(' and ') }} only.
            The venue also has {{ venueLevels.length - levels.length }} upper
            level{{ venueLevels.length - levels.length === 1 ? '' : 's' }} that {{ venueLevels.length - levels.length === 1 ? 'is' : 'are' }} closed for this show.
          </p>
        </div>

        <div class="section-strip">
          <span
            v-for="sec in activeSections"
            :key="sec.region"
            class="section-chip"
            :style="{ '--zone': zoneColor(sec.region) }"
          >
            <b>{{ sec.region }}</b>
            <span>{{ sec.name }}</span>
            <span class="muted">from {{ money(sec.price, performance.currency) }}</span>
          </span>
        </div>

        <div class="map-scroll">
          <div class="map-inner" :style="{ width: planWidth + 'px' }">
            <div class="stage-wrap">
              <div class="stage" :style="{ width: stageWidth, transform: `translateX(${stageShift})` }">
                {{ stage.label || 'STAGE' }}
              </div>
            </div>

            <div
              ref="planEl"
              class="level-plan"
              :style="{ height: planHeight + 'px' }"
              role="group"
              :aria-label="`Seat map, level ${activeLevelNumber}`"
              @mousemove="onPlanMove"
              @mouseleave="clearHoveredRow"
            >
              <div
                v-if="hoveredRow && rowBandWidth"
                class="row-hover-layer"
                aria-hidden="true"
                :style="{ width: rowBandWidth + 'px' }"
              >
                <span
                  class="row-hover"
                  :style="{ top: ((hoveredRow - 1) * ROW_PITCH) + 'px' }"
                ></span>
              </div>
              <div class="row-gutter" aria-hidden="true">
                <span
                  v-for="rowNo in planRows"
                  :key="rowNo"
                  class="row-label"
                  :style="{ top: ((rowNo - 1) * ROW_PITCH) + 'px' }"
                >{{ rowNo }}</span>
              </div>
              <div
                v-for="group in ['left', 'center', 'right']"
                :key="group"
                class="zone"
                :class="`zone-${group}`"
                :style="{ width: zoneWidth(zones[group]) + 'px' }"
              >
                <div
                  v-for="section in zones[group]"
                  :key="section.region"
                  class="seat-block"
                  :style="{ top: blockTop(section) + 'px', width: (section.seat_count * SEAT_PITCH + BLOCK_PAD) + 'px', '--zone': zoneColor(section.region) }"
                >
                  <div v-for="row in section.rows" :key="row.row_no" class="seat-line">
                    <button
                      v-for="seat in row.seats"
                      :key="seat.session_seat_id"
                      type="button"
                      class="seat"
                      :class="[seat.status.toLowerCase(), { selected: isSelected(seat), mine: seat.holder_mine }]"
                      :disabled="seat.status !== 'AVAILABLE'"
                      :aria-label="`Level ${seat.level}, ${seat.section_name || seat.section} row ${seat.row_no} seat ${seat.seat_no}, ${seat.status.toLowerCase()}`"
                      :title="`${seat.region}-${seat.row_no}-${seat.seat_no} · ${seat.tier_name} · ${money(seat.price_cents, seat.currency)}`"
                      @click="toggleSeat(seat)"
                    >
                      <span class="dot"></span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <p class="map-hint">Rows run from the stage to the rear; use the thin scrollbar on the right to see the back rows.</p>

        <div class="legend" :style="{ '--zone': ZONE_COLORS.A }">
          <span><i class="l-avail"></i>Available · 可选</span>
          <span><i class="l-sel"></i>Selected · 已选</span>
          <span><i class="l-held"></i>On hold · 暂时预留</span>
          <span><i class="l-sold"></i>Sold · 已售</span>
          <span><i class="l-blocked"></i>Blocked · 已封锁</span>
          <span><i class="l-mine"></i>Your hold · 你的预留</span>
        </div>

        <div v-if="soldOut" class="notice notice-warn" style="margin-top: 16px">This performance has no seats available.</div>
      </section>

      <aside class="panel summary">
        <div class="recommend-box">
          <h3 style="font-size: 18px">Find an adjacent block</h3>
          <p class="muted small">
            Same row, same region, no aisle crossed. Total price must stay within your budget.
          </p>
          <div class="recommend-controls">
            <label class="recommend-field">
              <span>People</span>
              <select v-model.number="recommendParty" class="input">
                <option v-for="n in [2, 3, 4]" :key="n" :value="n">{{ n }}</option>
              </select>
            </label>
            <label class="recommend-field">
              <span>Region</span>
              <select v-model="recommendRegion" class="input">
                <option v-for="r in activeRegionChoices" :key="r.value" :value="r.value">{{ r.label }}</option>
              </select>
            </label>
            <label class="recommend-field">
              <span>Budget (HKD)</span>
              <input
                v-model="recommendBudget"
                class="input"
                type="number"
                min="0"
                step="0.01"
                inputmode="decimal"
                placeholder="Any"
              />
            </label>
          </div>
          <button
            class="btn btn-outline btn-sm btn-block"
            type="button"
            :disabled="finding || !regionOptions.length"
            @click="findTogether"
          >
            {{ finding ? 'Searching…' : 'Find seats together' }}
          </button>
          <div v-if="recommendError" class="notice notice-error" style="margin-top: 10px">
            {{ recommendError }}
          </div>
          <div v-if="recommendMessage" class="notice notice-warn" style="margin-top: 10px">
            {{ recommendMessage }}
          </div>
          <div v-if="recommendations.length" class="recommend-list">
            <div v-for="rec in recommendations" :key="rec.seats.map((s) => s.session_seat_id).join('-')" class="recommend-card">
              <div class="recommend-head">
                <div>
                  <strong>{{ rec.seats.map((s) => s.seat_label).join(', ') }}</strong>
                  <div class="muted small">{{ rec.seats[0].tier_name }} · {{ rec.seats[0].row_no }} row</div>
                </div>
                <span>{{ money(rec.total_amount_cents, rec.currency) }}</span>
              </div>
              <div class="recommend-reason">{{ rec.reason }}</div>
              <button class="btn btn-gold btn-sm btn-block" type="button" @click="selectRecommendation(rec)">
                Select these seats
              </button>
            </div>
          </div>
        </div>

        <h3 style="margin-top: 22px">Your selection</h3>
        <div class="venue">{{ performance.venue.name }}</div>
        <div class="muted small" style="margin-top: 6px">Up to {{ maxSeats }} seats · held for 5 minutes at checkout</div>

        <div class="summary-seats">
          <div v-if="!selectedSeats.length" class="muted small">Tap an available seat on the plan to add it here.</div>
          <div v-for="seat in selectedSeats" :key="seat.session_seat_id" class="summary-seat">
            <span>
              <strong>L{{ seat.level }} {{ seat.region + '-' + seat.row_no + '-' + seat.seat_no }}</strong>
              <span class="muted"> · {{ seat.tier_name }}</span>
            </span>
            <span>{{ money(seat.price_cents, seat.currency) }}</span>
          </div>
        </div>

        <div v-if="actionError" class="notice notice-error">{{ actionError }}</div>

        <div class="summary-total">
          <span>{{ selectedSeats.length }} seat{{ selectedSeats.length === 1 ? '' : 's' }}</span>
          <strong>{{ totalLabel }}</strong>
        </div>
        <div class="summary-note">Price includes all fees. Payment is completed in the next step.</div>

        <div class="summary-actions">
          <button class="btn btn-gold btn-block" type="button" :disabled="busy || !selectedSeats.length" @click="reserve">
            {{ busy ? 'Reserving…' : (session.token ? 'Reserve seats' : 'Sign in to reserve') }}
          </button>
          <button v-if="selectedSeats.length" class="btn btn-outline btn-block btn-sm" type="button" :disabled="Boolean(retryReservation)" @click="clearSelection">Clear selection</button>
        </div>
      </aside>
    </div>
  </div>
</template>
