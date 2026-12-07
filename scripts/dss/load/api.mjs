import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DSS_POLICY } from '@wolfari/dss-core';
import { verifyDay } from '../verification/reference.ts';

/** Runs only inside trip-integration's disposable, isolated DSS HTTP fixture. */
export async function apiCapScenario({
  trip,
  place,
  scope,
  createIntent,
  request,
  bearer,
  owner,
  firstDate,
  secondDate,
  effects,
  routing,
  pass,
}) {
  const t = await trip('P3-06 request cap');
  const locations = [await place(t, 201), await place(t, 202)];
  const dates = [
    firstDate,
    secondDate,
    new Date(Date.parse(secondDate + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10),
  ];
  const route = '/api/v1/trips/' + t.id + '/recommendations/route-order';
  const before = await effects(t);
  const samples = [];
  for (const total of [
    DSS_POLICY.requestedPerRequest - 1,
    DSS_POLICY.requestedPerRequest,
    DSS_POLICY.requestedPerRequest + 1,
  ]) {
    const days = [];
    for (let offset = 0; offset < total; offset += DSS_POLICY.requestedPerDay) {
      const size = Math.min(total - offset, DSS_POLICY.requestedPerDay);
      // First half at the same node, then a single 45-minute directed fixture leg.
      // All 50 one-minute visits fit within the actual 10-hour fixture window.
      const refs = Array.from({ length: size }, (_, i) =>
        createIntent(locations[Number(i >= Math.ceil(size / 2))]),
      );
      const day = scope(dates[days.length], refs);
      day.duration_overrides = refs.map((occurrence) => ({ occurrence, minutes: 1 }));
      days.push(day);
    }
    const body = {
      expected_plan_version: t.plan_version,
      travel_mode: 'DRIVING',
      apply_mode: 'ORDER_AND_TIME',
      days,
    };
    const start = performance.now();
    const response = await request(route, 'POST', body, bearer(owner));
    const sample = {
      requested: total,
      latency_ms: performance.now() - start,
      http: response.status,
      request_bytes: Buffer.byteLength(JSON.stringify(body)),
      response_bytes: Buffer.byteLength(JSON.stringify(response.body)),
    };
    if (total > DSS_POLICY.requestedPerRequest) {
      assert.equal(response.status, 422, JSON.stringify(response.body));
      assert.equal(response.body.error.code, 'DSS_SCOPE_TOO_LARGE');
      assert.partialDeepStrictEqual(response.body.error.details, {
        actual: total,
        limit: DSS_POLICY.requestedPerRequest,
      });
    } else {
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const receipt = response.body.data;
      assert.equal(receipt.counts.requested, total);
      assert.ok(receipt.applicable && receipt.apply_groups.length > 0);
      const created = receipt.apply_groups
        .flatMap((g) => g.operations)
        .filter((op) => op.type === 'CREATE_ACTIVITY');
      assert.ok(created.length > 0);
      const scheduled = [];
      assert.deepEqual(
        receipt.day_results.map((d) => d.scheduled_date),
        days.map((d) => d.scheduled_date),
      );
      for (const [i, result] of receipt.day_results.entries()) {
        const d = days[i];
        const found = new Map(result.outcomes.map((o) => [o.occurrence_key, o]));
        const window = [
          Date.parse(d.available_windows[0].starts_at),
          Date.parse(d.available_windows[0].ends_at),
        ];
        const visits = d.requested.map((ref) => {
          const got = found.get(ref.occurrence_key);
          assert.ok(
            got && got.selected_location_id === ref.selected_location_id && got.candidate_visit_id,
          );
          if (got.status !== 'UNPLACED') scheduled.push(got.candidate_visit_id);
          return {
            id: got.candidate_visit_id,
            node: locations.indexOf(ref.selected_location_id),
            duration: 60000,
            windows: [window],
          };
        });
        assert.deepEqual(
          verifyDay(
            {
              visits,
              window,
              routes: [
                [0, 45 * 60000],
                [45 * 60000, 0],
              ],
            },
            result,
          ),
          [],
        );
      }
      assert.deepEqual(created.map((op) => op.candidate_visit_id).sort(), scheduled.sort());
      Object.assign(sample, {
        scheduled: scheduled.length,
        unplaced: receipt.counts.unplaced,
        groups: receipt.apply_groups.length,
        stop: receipt.search_stop_reason,
        response_sha256: createHash('sha256').update(JSON.stringify(response.body)).digest('hex'),
      });
    }
    samples.push(sample);
  }
  assert.deepEqual(await effects(t), before);
  pass(
    'P3-06 TEST_FIXTURE HTTP known-feasible selected occurrence cap; independent witnesses ' +
      JSON.stringify(samples),
  );
  // Pause a cold cache miss and observe cancellation on the provider's socket,
  // while its normal HTTP response is still blocked by the fixture gate.
  const location = await place(t, 203);
  const controller = new AbortController();
  const gate = routing.pauseNext();
  try {
    const pending = request(
      route,
      'POST',
      {
        expected_plan_version: t.plan_version,
        travel_mode: 'DRIVING',
        apply_mode: 'ORDER_AND_TIME',
        days: [scope(firstDate, [createIntent(location)])],
      },
      bearer(owner),
      controller.signal,
    );
    const cancelled = assert.rejects(pending, { name: 'AbortError' });
    await gate.entered;
    controller.abort();
    await cancelled;
    let timer;
    try {
      await Promise.race([
        gate.disconnected,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error('HTTP disconnect did not cancel downstream OSRM request')),
            2000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    controller.abort();
    gate.release();
  }
  assert.deepEqual(await effects(t), before);
  pass('P3-06 HTTP client disconnect cancels active Gateway, Trip, Travel and provider request');
}
