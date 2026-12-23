import assert from 'node:assert/strict';

const REASON = 'Nhà cung cấp báo sự cố, tạm tắt';
const SECRET = 'KHOA-BI-MAT-KHONG-DUOC-LUU';

/**
 * Admin console, phase 4: provider switches and limits. Takes what `runAdminTripTests` takes.
 * `travel`: `{ calls() }` when Travel runs against a counting weather server, else undefined.
 */
export async function runAdminProviderTests({ request, query, admin, member, travel, pass }) {
  const get = (path, headers = admin.headers) =>
    request(`/api/v1/admin/${path}`, 'GET', undefined, headers);
  const put = (path, body, headers = admin.headers) =>
    request(`/api/v1/admin/configs/${path}`, 'PUT', body, headers);
  const change = (expected_version, enabled, config = {}) => ({
    config_key: 'OPEN_METEO',
    enabled,
    config,
    expected_version,
    reason: REASON,
  });

  for (const [headers, status] of [
    [{}, 401],
    [member.headers, 403],
  ]) {
    assert.equal((await get('providers', headers)).status, status);
    assert.equal((await put('travel/WEATHER', change(1, false), headers)).status, status);
  }
  assert.equal(
    (
      await put('travel/WEATHER', change(1, false), {
        ...admin.headers,
        origin: 'https://evil.example',
      })
    ).status,
    403,
  );
  pass('AD-01/AD-02/AD-18 provider settings need an ADMIN session and the console origin');

  if (!travel) {
    assert.equal((await get('providers')).body.data.travel, null);
    assert.equal((await put('travel/WEATHER', change(1, false))).status, 503);
    pass('AD-16 providers of a stopped service are null');
    return;
  }

  const row = async () =>
    (
      await query(
        'travel',
        "SELECT enabled,config,version FROM provider_configs WHERE provider='OPEN_METEO'",
      )
    )[0];
  const logs = async () => (await query('travel', 'SELECT * FROM admin_audit_logs')).length;
  const weather = async (longitude) => {
    const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const path = `/api/v1/travel/weather?latitude=16.05&longitude=${longitude}&date=${date}`;
    return request(path, 'GET', undefined, member.headers);
  };
  const shown = async () => {
    const { body } = await get('providers');
    assert(!JSON.stringify(body).includes(SECRET));
    return body.data.travel.find((item) => item.provider === 'OPEN_METEO');
  };

  const first = await shown();
  assert.deepEqual(
    [first.enabled, first.daily_limit, first.max_daily_limit, first.version, first.configured],
    [true, 9000, 9000, 1, true],
  );
  for (const [body, status] of [
    [{ ...change(1, false), reason: 'ngắn' }, 400],
    [{ ...change(1, false), reason: undefined }, 400],
    [{ ...change(1, false), api_key: SECRET }, 400],
    [change(1, false, { api_key: SECRET }), 400],
    [change(1, false, { daily_limit: 9001 }), 400],
    [change(1, false, { daily_limit: 0 }), 400],
    [change(1, false, { daily_limit: '5' }), 400],
    [change(1, false, []), 400],
    [{ ...change(1, false), config_key: 'GEOAPIFY' }, 400],
    [{ ...change(1, false), enabled: 'false' }, 400],
    [change(2, false), 409],
    [change(1, true), 409],
  ])
    assert.equal((await put('travel/WEATHER', body)).status, status, JSON.stringify(body));
  assert.equal((await put('travel/DSS', change(1, false))).status, 404);
  assert.equal((await put('finance/PRICE', change(1, false))).status, 404);
  assert.deepEqual(await row(), { enabled: true, config: {}, version: 1 });
  assert.equal(await logs(), 0);
  pass('AD-14 unknown fields, keys, bad limits and stale versions: refused, nothing stored');

  await query(
    'travel',
    'ALTER TABLE admin_audit_logs ADD CONSTRAINT test_block CHECK (false) NOT VALID',
  );
  const refused = await put('travel/WEATHER', change(1, false));
  await query('travel', 'ALTER TABLE admin_audit_logs DROP CONSTRAINT test_block');
  assert.equal(refused.status, 503);
  assert.equal((await row()).version, 1);
  pass('a setting that cannot be logged does not change');

  const before = await weather(108.2);
  assert.equal(before.status, 200);
  const calls = travel.calls();
  assert(calls >= 1);
  const both = await Promise.all([
    put('travel/WEATHER', change(1, false)),
    put('travel/WEATHER', change(1, false)),
  ]);
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
  assert.deepEqual((await weather(108.2)).body.data, before.body.data);
  await query('travel', "UPDATE provider_cache SET expires_at=fetched_at+interval '1 millisecond'");
  const stale = await weather(108.2);
  assert.deepEqual(stale.body.data, before.body.data);
  assert.equal(stale.body.meta.stale, true);
  assert.notEqual((await weather(107.6)).status, 200);
  assert.equal(travel.calls(), calls);
  pass('AD-15 switched off: no new call, cached answers stay, the rest fails clearly');

  assert.equal((await put('travel/WEATHER', change(2, true, { daily_limit: 1 }))).status, 200);
  assert.notEqual((await weather(107.6)).status, 200);
  assert.equal(travel.calls(), calls);
  assert.equal((await put('travel/WEATHER', change(3, true))).status, 200);
  assert.equal((await weather(107.6)).status, 200);
  assert.equal(travel.calls(), calls + 1);
  const last = await shown();
  assert.deepEqual([last.enabled, last.version, last.calls_today], [true, 4, calls + 1]);
  assert(last.last_call_at && last.last_success_at);
  pass('a lower daily limit holds; switched on again, calls resume');

  const { items } = (await get('audit-logs?service=travel&target_id=OPEN_METEO')).body.data;
  assert.deepEqual(
    items.map((item) => item.detail),
    ['daily_limit=9000', 'enabled=true, daily_limit=1', 'enabled=false'],
  );
  for (const item of items) {
    assert.equal(item.action, 'ADMIN_PROVIDER_UPDATED');
    assert.equal(item.actor.name, admin.name);
    assert.equal(item.reason, REASON);
  }
  pass('every change is in the audit log with operator, reason and new values');

  const price = {
    ...change(1, false),
    config_key: 'FLIGHT_PRICE',
  };
  const { automation } = (await get('providers')).body.data;
  assert.equal(automation[0].enabled, true);
  assert.equal(
    (await put('automation/PRICE', { ...price, config: { daily_limit: 5 } })).status,
    400,
  );
  assert.equal((await put('automation/PRICE', price)).status, 200);
  const capabilities = await request(
    '/api/v1/price-watch-capabilities',
    'GET',
    undefined,
    member.headers,
  );
  assert.equal(capabilities.body.data.available, false);
  assert.equal(
    (await put('automation/PRICE', { ...price, enabled: true, expected_version: 2 })).status,
    200,
  );
  assert.equal(
    (await get('audit-logs?service=automation')).body.data.items[0].detail,
    'enabled=true',
  );
  pass('switching price checks off makes them unavailable to members too');
}
