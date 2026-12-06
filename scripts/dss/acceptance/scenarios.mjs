import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { candidate, catalogRevision, hash, scope, version } from './target.mjs';

const positiveCategories = new Map([['cafe', 45], ['restaurant', 60]]);
const time = (date, hhmm) => date + 'T' + hhmm + ':00+07:00';
const dateAfter = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

function checkResponse(response, expected) {
  assert.equal(response.status, expected, 'HTTP ' + response.status + ' — ' + (response.body?.error?.code ?? 'unexpected response'));
  return response.body.data;
}

// Compare the actual order to an independently fetched directed table, using the selected
// snapshot coordinates. Missing source hours must remain visible even for a positive proposal.
async function checkItinerary(target, preview, selected, requested, available) {
  assert.equal(preview.versions.catalog, candidate);
  assert.equal(preview.versions.graph, target.graphRevision);
  assert.equal(preview.versions.profile, target.profileRevision);
  assert.equal(preview.day_results.length, 1);
  assert.equal(preview.applicable, true);
  assert.equal(preview.apply_groups.length, 1);
  const day = preview.day_results[0];
  assert.equal(day.outcomes.length, 2);
  assert.equal(new Set(day.ordered_occurrence_ids).size, 2);
  assert.equal(day.counts.requested, 2);
  assert.equal(day.counts.unplaced, 0);
  assert.equal(day.counts.scheduled_conditional, 2);
  assert.equal(day.proposal_assessment.feasibility, 'INDETERMINATE');
  assert.equal(day.proposal_assessment.completeness, 'COMPLETE');
  assert.deepEqual(day.counts, preview.counts);
  assert.deepEqual(day.outcomes.map(o => o.occurrence_key).sort(), requested.map(r => r.occurrence_key).sort());
  const places = new Map(selected.map(x => [x.location, x.place]));
  const order = day.ordered_occurrence_ids.map(id => {
    const outcome = day.outcomes.find(o => o.candidate_visit_id === id);
    assert.ok(outcome);
    const place = places.get(outcome.selected_location_id);
    assert.ok(place);
    assert.equal(outcome.status, 'SCHEDULED_CONDITIONAL');
    const minutes = place.planning_facts.duration_minutes.value ?? positiveCategories.get(place.category);
    const start = Date.parse(outcome.timing.starts_at);
    const end = Date.parse(outcome.timing.ends_at);
    assert.equal(end - start, minutes * 60000);
    assert.equal(outcome.timing.duration_minutes, minutes);
    if (place.planning_facts.duration_minutes.value === null) {
      assert.equal(outcome.timing.duration_origin, 'POLICY_ESTIMATE');
      assert.equal(outcome.timing.duration_policy_version, 'dss-duration-v1');
    }
    assert.ok(start >= Date.parse(available.starts_at) && end <= Date.parse(available.ends_at));
    return { place, outcome, start, end };
  });
  const coords = order.map(({place}) => {
    const { longitude, latitude } = place.planning_facts.coordinates.value;
    return longitude + ',' + latitude;
  }).join(';');
  const response = await fetch(target.osrm + '/table/v1/driving/' + coords + '?annotations=duration,distance', {signal: AbortSignal.timeout(4000)});
  assert.equal(response.status, 200);
  const matrix = await response.json();
  assert.equal(matrix.code, 'Ok');
  const seconds = matrix.durations[0][1];
  assert.ok(Number.isFinite(seconds) && seconds > 0);
  assert.ok(matrix.distances[0][1] > 0);
  assert.ok(order[1].start >= order[0].end + Math.round(seconds * 1000), 'Insufficient time for directed leg');
  const route = preview.provider_evidence.filter(e => e.source === 'OSRM');
  assert.ok(route.length > 0 && route.every(e => !e.is_mock && !e.stale && e.revision === target.graphRevision && e.fetched_at));
  return { order, seconds, metres: matrix.distances[0][1], route: route.map(e => e.id), tableHash: hash(matrix) };
}

export async function runLiveAcceptance({ target, request, bearer, account, tripBody, query, pass }) {
  const owner = await account('DSS isolated acceptance');
  const authorization = bearer(owner);
  const date = dateAfter(3);
  const report = { started: new Date().toISOString(), status: 'IN_PROGRESS', candidate, catalogRevision,
    postgresContainer: target.pgId, osrmContainer: target.osrmId, graph: target.graphRevision, profile: target.profileRevision,
    regions: [] };
  const saveReport = () => writeFile(target.report, JSON.stringify(report, null, 2) + '\n', 'utf8');
  try {
    for (const { code, visits } of target.centers) {
      const run = { code, status: 'IN_PROGRESS', started: new Date().toISOString() };
      report.regions.push(run);
      await saveReport();
      const t = checkResponse(await request('/api/v1/trips', 'POST', {
        ...tripBody('DSS P3 acceptance ' + code), start_at: time(date, '00:00'), end_at: time(date, '23:59')
      }, authorization), 201);
      const base = '/api/v1/trips/' + t.id;
      const plan = async () => checkResponse(await request(base + '/plan', 'GET', undefined, authorization), 200);
      const selected = [];
      let expectedVersion = t.plan_version;
      for (const center of visits) {
        const params = new URLSearchParams({ latitude: String(center.latitude), longitude: String(center.longitude),
          radius_m: '4000', category: 'cafe', dss_region_codes: code, limit: '40' });
        const search = await request(base + '/places/search?' + params, 'GET', undefined, authorization);
        const hits = checkResponse(search, 200);
        assert.equal(search.body.meta.snapshot_id, version);
        const hit = hits.find(p => {
          const facts = p.planning_facts;
          return p.provider === 'WOLFARI' && p.province_code === code && positiveCategories.has(p.category) &&
            facts?.canonical_key === p.id && facts.catalog_revision === catalogRevision && facts.hours.value === null &&
            facts.region.value?.code === code && facts.coordinates.value && !facts.coordinates.value.pileup &&
            selected.every(s => s.place.id !== p.id && (Math.abs(p.coordinates.latitude - s.place.coordinates.latitude) +
              Math.abs(p.coordinates.longitude - s.place.coordinates.longitude) > 0.001));
        });
        assert.ok(hit, 'Missing two distinct real positive records for ' + code);
        const result = checkResponse(await request(base + '/selected-locations', 'POST',
          { selection_token: hit.selection_token, expected_plan_version: expectedVersion },
          { ...authorization, 'idempotency-key': randomUUID() }), 201);
        expectedVersion = result.version?.plan_version ?? result.plan_version;
        selected.push({ location: result.location_id, place: hit, searchHash: hash(search.body) });
      }
      const before = await plan();
      assert.equal(before.activities.length, 0);
      assert.equal(before.plan_version, expectedVersion);
      for (const { location, place } of selected) {
        const saved = before.selected_locations.find(s => s.id === location);
        assert.ok(saved);
        assert.equal(saved.provider_place_id, place.id);
        assert.deepEqual(saved.planning_facts, place.planning_facts);
      }
      const requested = selected.map(s => ({ selected_location_id: s.location, occurrence_key: randomUUID(), intent: 'CREATE_ACTIVITY' }));
      const available = { starts_at: time(date, '08:00'), ends_at: time(date, '18:00') };
      const preview = checkResponse(await request(base + '/recommendations/route-order', 'POST', {
        expected_plan_version: expectedVersion, travel_mode: 'DRIVING', apply_mode: 'ORDER_AND_TIME',
        days: [{ scheduled_date: date, requested, movable_activity_ids: [], available_windows: [available] }]
      }, authorization), 200);
      const checked = await checkItinerary(target, preview, selected, requested, available);
      assert.deepEqual(await plan(), before);
      run.trip = t.id;
      run.recommendation = preview.recommendation_id;
      run.applyRequest = randomUUID();
      run.previewHash = hash(preview);
      run.counts = preview.counts;
      run.status = 'APPLY_INTENT';
      await saveReport();
      const applied = checkResponse(await request('/api/v1/recommendations/' + preview.recommendation_id + '/apply', 'POST',
        {expected_plan_version: expectedVersion, item_ids: preview.apply_groups.map(g => g.item_id)},
        {...authorization, 'idempotency-key': run.applyRequest}), 200);
      const after = await plan();
      assert.equal(after.plan_version, expectedVersion + 1);
      assert.equal(after.activities.length, 2);
      const actual = [...after.activities].sort((a,b) => a.position - b.position);
      for (const [index, row] of actual.entries()) {
        const expected = checked.order[index].outcome;
        assert.equal(row.selected_location_id, expected.selected_location_id);
        assert.equal(Date.parse(row.starts_at), Date.parse(expected.timing.starts_at));
        assert.equal(Date.parse(row.ends_at), Date.parse(expected.timing.ends_at));
      }
      const [receipt] = await query('trip', 'SELECT status,apply_request_id FROM recommendation_receipts WHERE id=$1', [preview.recommendation_id]);
      assert.equal(receipt?.status, 'APPLIED');
      assert.equal(receipt.apply_request_id, run.applyRequest);
      Object.assign(run, {
        status: 'PASS', ended: new Date().toISOString(), proposal: preview.proposal_assessment, resulting: preview.resulting_plan_assessment,
        requested: preview.counts.requested, scheduled: preview.counts.scheduled_checked + preview.counts.scheduled_conditional,
        unplaced: preview.counts.unplaced, used_legs: checked.order.length - 1, independent_check: 'PASS', route_source: 'OSRM_SELF_HOST',
        locations: selected.map(({place, searchHash}) => ({canonical: place.id, searchHash, category: place.category,
          source: place.planning_facts.coordinates.evidence, hours: place.planning_facts.hours, duration: place.planning_facts.duration_minutes})),
        seconds: checked.seconds, metres: checked.metres, tableHash: checked.tableHash, routeEvidenceIds: checked.route,
        applyStatus: receipt.status, applyHash: hash(applied), readbackHash: hash(after), planVersion: after.plan_version,
      });
      await saveReport();
      pass('P3 real catalog, directed route, signed selection, checked preview and applied Plan ' + code);
    }
    assert.deepEqual(report.regions.map(r => r.code), scope);
    report.status = 'PASS';
  } catch (error) {
    report.status = 'FAIL';
    throw error;
  } finally {
    report.ended = new Date().toISOString();
    await saveReport();
  }
}
