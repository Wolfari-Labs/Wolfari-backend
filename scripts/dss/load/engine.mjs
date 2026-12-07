import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { verifyDay } from '../verification/reference.ts';

const require = createRequire(import.meta.url);
const core = require('../../../packages/dss-core/dist');
const { SearchPool } = require('../../../apps/travel-intelligence-service/dist/dss/search-pool');
const { DSS_POLICY: policy } = core;
const minute = 60_000;
const iso = (time) => new Date(time).toISOString();
const idFor = (i) => '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');

/** Deterministic test-only hours and directed matrix. Even the slower edge leaves
 * time to visit every occurrence in input order. This is a witness, not an exhaustive search. */
function fixture(total) {
  const days = [],
    reference = [],
    request = {
      expected_plan_version: 1,
      travel_mode: 'DRIVING',
      apply_mode: 'ORDER_AND_TIME',
      days: [],
    };
  for (let offset = 0; offset < total; offset += policy.requestedPerDay) {
    const midnight = Date.UTC(2026, 11, 7 + days.length);
    const date = iso(midnight).slice(0, 10);
    const window = [midnight + 8 * 60 * minute, midnight + 18 * 60 * minute];
    const size = Math.min(total - offset, policy.requestedPerDay);
    const routes = Array.from({ length: size }, (_, i) =>
      Array.from({ length: size }, (_, j) => (i === j ? 0 : i < j ? minute : 2 * minute)),
    );
    const visits = Array.from({ length: size }, (_, i) => ({
      id: idFor(offset + i),
      node: i,
      duration: 5 * minute,
      windows: [window],
    }));
    const requested = visits.map(({ id }) => ({ activity_id: id }));
    request.days.push({
      scheduled_date: date,
      requested,
      available_windows: [{ starts_at: iso(window[0]), ends_at: iso(window[1]) }],
      movable_activity_ids: visits.map((v) => v.id),
    });
    reference.push({ window, visits, routes });
    days.push({
      date,
      applyMode: request.apply_mode,
      windows: [{ startMs: window[0], endMs: window[1] }],
      matrix: routes.map((r) =>
        r.map((durationMs) => ({ durationMs, evidenceId: 'TEST_FIXTURE:directed' })),
      ),
      visits: visits.map((v) => ({
        identity: { activity_id: v.id },
        requested: true,
        movable: true,
        node: v.node,
        savedMinutes: v.duration / minute,
        taxonomy: 'other',
        hours: {
          status: 'SOURCE_SUPPORTED',
          origin: 'PROVIDER',
          stale: false,
          evidence: {
            source: 'TEST_FIXTURE',
            record_id: v.id,
            revision: 'load-v1',
            license: 'TEST_FIXTURE',
            attribution: 'Synthetic operating hours',
            fetched_at: iso(midnight),
          },
          value: {
            kind: 'ACCESS',
            raw: 'TEST_FIXTURE',
            parser_version: 'load-v1',
            timezone: 'UTC',
            windows: [],
            exceptions: [{ date, windows: [{ start_minute: 480, end_minute: 1080 }] }],
          },
        },
      })),
    });
  }
  return { request, days, reference };
}

export async function engineSuite(record) {
  const pool = new SearchPool();
  const signal = new AbortController().signal;
  const under = fixture(policy.requestedPerRequest - 1);
  const at = fixture(policy.requestedPerRequest);
  const over = fixture(policy.requestedPerRequest + 1);
  async function solve(f, group) {
    core.parseRouteOrderRequest(f.request);
    const start = performance.now();
    return pool.run(signal, async () => {
      const admitted = performance.now();
      const results = await pool.search(f.days, Date.now() + policy.travelDeadlineMs, signal);
      const end = performance.now();
      let checked = 0;
      let evaluations = 0;
      for (const [index, reply] of results.entries()) {
        assert.deepEqual(verifyDay(f.reference[index], reply.result), []);
        checked += reply.result.counts.scheduled_checked;
        evaluations += reply.evaluations;
      }
      assert.ok(checked > 0, 'Known-feasible fixture must yield a nonempty verified proposal');
      assert.ok(evaluations <= policy.evaluations);
      const count = f.reference.reduce((n, d) => n + d.visits.length, 0);
      record({
        group,
        status: checked === count ? 'success' : 'partial',
        latency_ms: end - start,
        queue_ms: admitted - start,
        evaluations,
        scheduled_checked: checked,
        requested: count,
        result_bytes: Buffer.byteLength(JSON.stringify(results)),
        request_bytes: Buffer.byteLength(JSON.stringify(f.request)),
        stop: results.map((r) => r.stopReason),
      });
    });
  }
  try {
    await solve(at, 'cold-worker-at-cap');
    for (let i = 0; i < 3; i++) {
      await solve(under, 'warm-worker-under-cap');
      await solve(at, 'warm-worker-at-cap');
    }
    const rejected = performance.now();
    assert.throws(() => core.parseRouteOrderRequest(over.request), /DSS_SCOPE_TOO_LARGE/);
    record({
      group: 'over-request-cap',
      status: 'scope_rejected',
      latency_ms: performance.now() - rejected,
    });
    // Keep the first request admitted to exercise queue wait expiry independently of CPU speed.
    let release;
    const held = pool.run(
      signal,
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    try {
      const queue = Array.from({ length: policy.queue + 1 }, (_, i) => {
        const start = performance.now();
        return pool
          .run(signal, async () => {
            throw Error('UNEXPECTED_ADMISSION');
          })
          .catch((error) => {
            assert.equal(error.message, 'DSS_QUEUE_FULL');
            record({
              group: i === policy.queue ? 'queue-full' : 'queue-expiry',
              status: 'DSS_QUEUE_FULL',
              latency_ms: performance.now() - start,
            });
          });
      });
      await Promise.all(queue);
      const controller = new AbortController();
      const waiting = pool.run(controller.signal, () => assert.fail('cancelled task ran'));
      controller.abort();
      await assert.rejects(waiting, /CANCELLED/);
    } finally {
      release();
      await held;
    }
    const running = new AbortController();
    const start = performance.now();
    const pending = pool.run(running.signal, () =>
      pool.search(at.days, Date.now() + policy.travelDeadlineMs, running.signal),
    );
    await sleep(5);
    running.abort();
    const stopped = await pending;
    assert.ok(stopped.some((r) => r.stopReason === 'CANCELLED'));
    for (const [i, r] of stopped.entries())
      assert.deepEqual(verifyDay(at.reference[i], r.result), []);
    record({ group: 'running-cancel', status: 'cancelled', latency_ms: performance.now() - start });
    const expired = await pool.run(signal, () => pool.search(at.days, Date.now() - 1, signal));
    assert.ok(expired.every((r) => r.stopReason === 'DEADLINE_EXCEEDED' && r.evaluations === 0));
    await solve(under, 'post-cancel-admission');
    const burst = Array.from({ length: policy.queue + 2 }, async () => {
      const start = performance.now();
      try {
        await solve(at, 'concurrent-engine');
      } catch (error) {
        assert.equal(error.message, 'DSS_QUEUE_FULL');
        record({
          group: 'concurrent-engine',
          status: 'DSS_QUEUE_FULL',
          latency_ms: performance.now() - start,
        });
      }
    });
    await Promise.all(burst);
    const rows = Array.from({ length: policy.validationActivities }, (_, i) => ({
      id: idFor(i),
      date: '2026-12-07',
      startMs: 60_000,
      endMs: 120_000,
    }));
    const expected = (rows.length * (rows.length - 1)) / 2;
    assert.deepEqual(core.validationLegs(rows), []);
    for (const size of [undefined, policy.maxPage]) {
      const seen = new Set();
      for (const offset of [0, size ?? policy.defaultPage, expected - 1]) {
        const start = performance.now();
        const page = core.validateSchedulePage(rows, [], offset, size);
        const ms = performance.now() - start;
        assert.equal(page.total_warnings, expected);
        assert.equal(page.warnings.length, Math.min(expected - offset, size ?? policy.defaultPage));
        for (const w of page.warnings) {
          const key = w.activity_ids.join('/');
          assert.ok(!seen.has(key) && w.reason === 'OVERLAP');
          seen.add(key);
        }
        record({
          group: 'DS04-' + (size ?? 'default'),
          status: 'success',
          latency_ms: ms,
          rendered: page.warnings.length,
          total: expected,
          offset,
          result_bytes: Buffer.byteLength(JSON.stringify(page)),
        });
      }
    }
    assert.throws(() => core.validateSchedulePage(rows, [], 0, policy.maxPage + 1), /INVALID_PAGE/);
  } finally {
    await pool.close();
  }
  return {
    fixture: 'TEST_FIXTURE',
    policy,
    queued_cancellation: 'PASS',
    expired_deadline: 'PASS',
    layers:
      'Worker and request parser, independent witnesses, DS04 core. HTTP overload mapping and provider timings use separate runs.',
  };
}
