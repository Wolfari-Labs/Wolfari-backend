import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Realistic trips on frozen real data: reviewed place profiles and OSRM driving tables.
 * Run directly to read the timelines: node scripts/dss/verification/trips.mjs [trip-id ...] */
const require = createRequire(import.meta.url);
export const core = require(
  process.env.DSS_CORE_DIST
    ? resolve(process.env.DSS_CORE_DIST)
    : '../../../packages/dss-core/dist/index.js',
);
const { places, trips } = JSON.parse(
  readFileSync(new URL('./fixtures/trips.json', import.meta.url), 'utf8'),
);
export { places, trips };
const MINUTE = 60000;
const at = (date, clock) => Date.parse(`${date}T${clock}:00+07:00`);

function visitOf(key, node, identity) {
  const { name, category, priority, area, duration_min, windows, preferred, meals, season } =
    places[key];
  const evidence = {
    source: 'team',
    record_id: key,
    revision: null,
    license: null,
    attribution: null,
    fetched_at: null,
  };
  return {
    identity,
    requested: true,
    movable: false,
    node,
    name,
    taxonomy: category,
    poiMinutes: duration_min,
    approved: true,
    profile: {
      priority,
      area,
      preferred,
      meals,
      season,
      indoor: null,
      ticket_vnd: null,
      tip: null,
    },
    hours: windows && {
      value: {
        raw: 'fixture',
        kind: 'ACCESS',
        timezone: 'Asia/Ho_Chi_Minh',
        parser_version: 'fixture',
        windows,
        exceptions: [],
      },
      origin: 'PROVIDER',
      status: 'SOURCE_SUPPORTED',
      stale: null,
      evidence,
    },
  };
}
/** `saved` adds activities that already have a day and time: { id, date, from, to, place?, movable? }. */
export function planTrip(id, { pace = 'BALANCED', saved = [], ...changes } = {}) {
  const trip = { ...trips.find((t) => t.id === id), ...changes };
  const matrix = trip.seconds.map((row, a) =>
    row.map((s, b) =>
      s === null
        ? { durationMs: null, reason: 'SNAP_TOO_FAR' }
        : { durationMs: s * 1000, distanceM: trip.metres[a][b] },
    ),
  );
  const pool = trip.places.map((key) =>
    visitOf(key, trip.nodes[key], {
      candidate_visit_id: key,
      occurrence_key: key,
      selected_location_id: key,
    }),
  );
  const activities = saved.map(({ id: activity_id, date, from, to, place, movable = false }) => ({
    date,
    visit: {
      ...(place
        ? visitOf(place, trip.nodes[place], { activity_id })
        : { identity: { activity_id }, requested: false, node: null, taxonomy: '', hours: null }),
      movable,
      interval: { startMs: at(date, from), endMs: at(date, to) },
    },
  }));
  const base = trip.base === undefined ? {} : { startAnchor: trip.nodes[trip.base] };
  const days = trip.dates.map((date) => {
    const [from, to] = trip.windows?.[date] ?? trip.day;
    return {
      date,
      windows: [{ startMs: at(date, from), endMs: at(date, to) }],
      visits: activities.filter((a) => a.date === date).map((a) => a.visit),
      applyMode: 'ORDER_AND_TIME',
      ...base,
      ...('startAnchor' in base ? { endAnchor: base.startAnchor } : {}),
    };
  });
  const started = performance.now();
  const answer = core.assignDays({
    days,
    pool,
    matrix,
    pace,
    baseline: 'SAVED_ORDER',
    savedOrder: saved.map((a) => a.id),
  });
  const elapsedMs = performance.now() - started;
  const byId = new Map(pool.map((v) => [v.identity.candidate_visit_id, v]));
  // The way a client sees it: an ordinary preview of the assigned days.
  const previews = days.map((day, d) => {
    const visits = [
      ...day.visits,
      ...answer.days[d].requested.flatMap((key) => byId.get(key) ?? []),
    ];
    return visits.length ? core.solveRouteDay({ ...day, visits, matrix }) : null;
  });
  const timeline = previews.map((preview, d) => {
    const rows = (preview?.result.outcomes ?? []).map((o) => ({
      id: o.candidate_visit_id ?? o.activity_id,
      status: o.status,
      reason: o.reason,
      start: o.timing && (Date.parse(o.timing.starts_at) - at(trip.dates[d], '00:00')) / MINUTE,
      end: o.timing && (Date.parse(o.timing.ends_at) - at(trip.dates[d], '00:00')) / MINUTE,
      reasons: o.explanation?.reasons,
    }));
    // Saved activities without a location are context for the engine, but part of the group's day.
    const context = activities
      .filter((a) => a.date === trip.dates[d] && !a.visit.requested)
      .map(({ visit: { identity, interval } }) => ({
        id: identity.activity_id,
        status: 'CONTEXT',
        start: (interval.startMs - at(trip.dates[d], '00:00')) / MINUTE,
        end: (interval.endMs - at(trip.dates[d], '00:00')) / MINUTE,
      }));
    return {
      date: trip.dates[d],
      visits: [...rows.filter((r) => r.start !== undefined), ...context].sort(
        (a, b) => a.start - b.start,
      ),
      unplaced: rows.filter((r) => r.start === undefined),
      breaks: (preview?.result.breaks ?? []).map((b) => ({
        kind: b.kind,
        start: (Date.parse(b.starts_at) - at(trip.dates[d], '00:00')) / MINUTE,
        end: (Date.parse(b.ends_at) - at(trip.dates[d], '00:00')) / MINUTE,
      })),
      driveMinutes: preview?.result.travel.minutes ?? 0,
    };
  });
  return {
    trip,
    timeline,
    unassigned: answer.unassigned,
    before: answer.before,
    after: core.totalQuality(previews.filter(Boolean).map((p) => p.quality)),
    evaluations: answer.evaluations,
    elapsedMs,
  };
}

const MEAL_STARTS = {
  BREAKFAST: [[360, 570]],
  LUNCH: [[660, 780]],
  DINNER: [[1050, 1200]],
  SNACK: [
    [570, 660],
    [840, 1020],
    [1200, 1350],
  ],
};
/** What a traveller would complain about, checked from the fixture alone and not from the engine. */
export function complaints({ trip, timeline }) {
  const issues = [];
  for (const { date, visits, unplaced, breaks } of timeline) {
    const weekday = new Date(date + 'T00:00Z').getUTCDay() || 7;
    const [from, to] = (trip.windows?.[date] ?? trip.day).map(
      (c) => Number(c.slice(0, 2)) * 60 + Number(c.slice(3)),
    );
    for (const row of unplaced) issues.push(`${date} promised but not placed: ${row.id}`);
    let previous;
    for (const row of [...visits, ...breaks.map((b) => ({ ...b, id: b.kind }))].sort(
      (a, b) => a.start - b.start,
    )) {
      if (previous && row.start < previous.end)
        issues.push(`${date} overlap: ${previous.id}/${row.id}`);
      if (row.start % 5) issues.push(`${date} odd start: ${row.id} at ${row.start}`);
      previous = row;
    }
    visits.forEach((row, i) => {
      const place = places[row.id];
      if (!place) return;
      if (row.start < from || row.end > to) issues.push(`${date} outside the day: ${row.id}`);
      const open = (place.windows ?? []).filter((w) => w.weekday === weekday);
      // Hours past midnight are two windows that touch at 24:00; no visit here crosses it.
      if (
        place.windows &&
        !open.some((w) => w.start_minute <= row.start && row.end <= w.end_minute)
      )
        issues.push(`${date} closed: ${row.id}`);
      if (place.category === 'restaurant' && place.meals.length) {
        const fits = place.meals.some((meal) =>
          MEAL_STARTS[meal].some(([a, b]) => a <= row.start && row.start <= b),
        );
        if (!fits) issues.push(`${date} not a meal time: ${row.id} at ${row.start}`);
        if (visits[i - 1] && places[visits[i - 1].id]?.category === 'restaurant')
          if (row.start - visits[i - 1].start < 150)
            issues.push(`${date} two meals in a row: ${row.id}`);
      }
      const next = visits[i + 1];
      if (!next || !places[next.id]) return;
      const [a, b] = [trip.nodes[row.id], trip.nodes[next.id]];
      const drive = trip.seconds[a][b] / 60;
      const needed = a === b ? 0 : drive + 10;
      if (next.start - row.end < needed)
        issues.push(`${date} no time to move: ${row.id}>${next.id}`);
      // A meal splits a long wait: rest, dinner and a walk are an evening, not a hole in the day.
      const meals = breaks.filter((k) => k.start >= row.end && k.end <= next.start);
      const edges = [row.end, ...meals.flatMap((k) => [k.start, k.end]), next.start];
      const pauses = edges.flatMap((edge, k) => (k % 2 ? [edge - edges[k - 1]] : []));
      const idle = Math.max(...pauses) - needed;
      // Two hours of rest around noon are normal in Vietnam; much more than that is wasted.
      if (idle > 150) issues.push(`${date} idle ${Math.round(idle)} min before ${next.id}`);
    });
    const last = visits.at(-1);
    const first = visits[0];
    const covers = (a, b, atLeast) =>
      breaks.some((k) => k.start >= a && k.end <= b + 60) ||
      visits.some(
        (v) =>
          Math.min(v.end, b) - Math.max(v.start, a) >=
          (places[v.id] && !places[v.id].meals.length ? atLeast : 30),
      );
    if (first && first.start < 690 && last.end > 780 && !covers(660, 810, 90))
      issues.push(`${date} no time for lunch`);
    if (first && first.start < 900 && last.end > 1140 && !covers(1050, 1230, 90))
      issues.push(`${date} no time for dinner`);
  }
  return issues;
}

function print(id) {
  const plan = planTrip(id);
  const text = (m) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  console.log(`\n${id}: ${plan.trip.places.length} places, ${Math.round(plan.elapsedMs)} ms`);
  for (const { date, visits, breaks, driveMinutes } of plan.timeline) {
    console.log(`  ${date}, driving ${driveMinutes} min`);
    for (const row of [...visits, ...breaks].sort((a, b) => a.start - b.start))
      console.log(
        `    ${text(row.start)}-${text(row.end)}  ${places[row.id]?.name ?? row.kind ?? row.id}  ${(row.reasons ?? []).join(' ')}`,
      );
  }
  if (plan.unassigned.length)
    console.log(
      '  left out:',
      plan.unassigned.map((u) => `${places[u.id].name} (${u.reason})`).join('; '),
    );
  console.log('  before', JSON.stringify(plan.before), '\n  after ', JSON.stringify(plan.after));
  for (const issue of complaints(plan)) console.log('  !!', issue);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const wanted = process.argv.slice(2);
  for (const { id } of trips) if (!wanted.length || wanted.includes(id)) print(id);
}
