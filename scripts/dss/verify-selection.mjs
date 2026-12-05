// Isolated PostgreSQL acceptance. A temp active pointer on one Travel connection
// lets the actual PlacesService search the inactive candidate without publishing it.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { connectDatabase } from '../migrations.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PlacesService } = require('../../apps/travel-intelligence-service/dist/places.service.js');
const {
  LocationService,
} = require('../../apps/trip-workspace-service/dist/planning/location.service.js');
const {
  RecommendationService,
} = require('../../apps/trip-workspace-service/dist/planning/recommendation.service.js');
const { publicPlace } = require('../../apps/api-gateway/dist/places-proxy.js');
const {
  readPlanLists,
} = require('../../apps/trip-workspace-service/dist/planning/plan.projection.js');
const { readPlaceSelection } = require('../../packages/common/dist/index.js');
const id = process.argv[2];
assert.match(id ?? '', /^[0-9a-f-]{36}$/);
const clients = {};
try {
  for (const service of ['trip', 'travel']) {
    const url = process.env[service.toUpperCase() + '_DATABASE_URL'];
    assert.equal(new URL(url).host, '127.0.0.1:35432');
    clients[service] = await connectDatabase(service, url);
    await clients[service].query('BEGIN');
  }
  const { trip, travel } = clients;
  const {
    rows: [candidate],
  } = await travel.query('SELECT * FROM public.poi_snapshots WHERE id=$1 AND NOT is_active', [id]);
  assert.equal(candidate?.manifest.status, 'complete');
  await travel.query(
    'CREATE TEMP TABLE poi_snapshots AS SELECT * FROM public.poi_snapshots WHERE false',
  );
  await travel.query(
    'INSERT INTO pg_temp.poi_snapshots SELECT * FROM public.poi_snapshots WHERE id=$1',
    [id],
  );
  await travel.query('UPDATE pg_temp.poi_snapshots SET is_active=true');
  const {
    rows: [poi],
  } = await travel.query(
    `SELECT * FROM pois WHERE snapshot_id=$1 AND discoverable AND province_code='48'
    AND source_dataset='osm' AND fetched_at IS NULL AND planning_facts->'hours'->>'status'='SOURCE_SUPPORTED' AND NOT coord_pileup LIMIT 1`,
    [id],
  );
  assert.ok(poi);
  const actor = randomUUID(),
    tripId = randomUUID(),
    legacyId = randomUUID();
  await trip.query(
    `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
    VALUES($1,'TEST_FIXTURE P1 propagation',now(),now()+interval '1 day','Asia/Ho_Chi_Minh',$2)`,
    [tripId, actor],
  );
  await trip.query(
    "INSERT INTO trip_members(trip_id,user_id,role,joined_at) VALUES($1,$2,'OWNER',now())",
    [tripId, actor],
  );
  await trip.query(
    `INSERT INTO selected_locations(id,trip_id,name,provider,provider_place_id,source,created_by_user_id)
    VALUES($1,$2,'TEST_FIXTURE missing coordinates','WOLFARI','legacy-missing','PROVIDER',$3)`,
    [legacyId, tripId, actor],
  );
  const secret = randomBytes(32).toString('hex');
  const config = { get: (key) => (key === 'PLACE_SELECTION_SECRET' ? secret : undefined) };
  const db = (client) => ({
    query: client.query.bind(client),
    withTransaction: (callback) => callback(client),
  });
  const placeService = new PlacesService(db(travel), config);
  const search = await placeService.search({
    actor_user_id: actor,
    trip_id: tripId,
    category: 'all',
    coordinates: { latitude: Number(poi.latitude), longitude: Number(poi.longitude) },
    query: poi.name_vi,
    limit: 30,
  });
  const hit = search.data.find((row) => row.id === poi.wolfari_key);
  assert.ok(hit, 'candidate returned by real search');
  assert.deepEqual(publicPlace(hit).planning_facts, poi.planning_facts);
  assert.equal(hit.fetched_at, undefined, 'PBF acquisition time must remain unknown');
  const selection = readPlaceSelection(hit.selection_token, secret, actor, tripId);
  assert.deepEqual(selection.place.planning_facts, poi.planning_facts);
  const location = await new LocationService(db(trip), config).mutate(
    {
      actor_user_id: actor,
      trip_id: tripId,
      expected_plan_version: 1,
      operation_id: randomUUID(),
      selection_token: hit.selection_token,
    },
    false,
    randomUUID(),
  );
  const lists = await readPlanLists(trip, tripId, 2);
  assert.deepEqual(
    lists.selected_locations.find((x) => x.id === location.location_id).planning_facts,
    poi.planning_facts,
  );
  const captured = Symbol('snapshot checked before recommendation engine');
  const snapshotDb = {
    withTransaction: async (callback) =>
      callback({
        query: (sql, params) =>
          sql.startsWith('SET TRANSACTION ISOLATION') ? Promise.resolve() : trip.query(sql, params),
      }),
  };
  // The test already holds one outer transaction; the real readPlanLists + wire mapping run here.
  let snapshotRead = false;
  const service = new RecommendationService(snapshotDb, {
    configured: true,
    recommend: async ({ plan }) => {
      const saved = plan.selected_locations.find((x) => x.id === location.location_id);
      assert.deepEqual(JSON.parse(saved.planning_facts_json), poi.planning_facts);
      const missing = plan.selected_locations.find((x) => x.id === legacyId);
      assert.ok(missing);
      assert.equal(missing.coordinates, undefined);
      assert.equal(JSON.parse(missing.planning_facts_json).coordinates.origin, 'LEGACY_UNVERIFIED');
      snapshotRead = true;
      throw captured;
    },
  });
  // RecommendationService normalizes transport failures; keep an explicit capture receipt.

  await service
    .preview({ actor_user_id: actor, trip_id: tripId, type: 'ALL' }, randomUUID())
    .catch(() => {});
  assert.equal(snapshotRead, true);
  assert.equal(
    (await trip.query('SELECT plan_version FROM trips WHERE id=$1', [tripId])).rows[0].plan_version,
    2,
  );
  console.log(
    JSON.stringify({
      candidate: id,
      poi: poi.wolfari_key,
      checks: [
        'Places',
        'Gateway projection',
        'signed selection',
        'Trip write',
        'Plan read',
        'trusted snapshot',
        'legacy ID preserved',
      ],
      status: 'PASS',
    }),
  );
} finally {
  for (const c of Object.values(clients)) {
    await c.query('ROLLBACK');
    await c.end();
  }
}
