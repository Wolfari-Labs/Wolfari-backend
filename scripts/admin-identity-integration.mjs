import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { root } from './config.mjs';

const REASON = 'Kiểm thử quản trị tài khoản';

function roleCommand(databaseUrl, args) {
  return new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [resolve(root, 'apps/identity-service/dist/admin-cli.js'), ...args],
      {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          DATABASE_URL: databaseUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += String(chunk)));
    child.once('error', reject);
    child.once('exit', (code) => done({ code, output }));
  });
}

/**
 * Admin console, phase 1, through the real Gateway, Identity and PostgreSQL. `createUser(name)`
 * returns a verified account { id, email, password }.
 */
export async function runAdminIdentityTests({
  request,
  query,
  databaseUrl,
  origin,
  createUser,
  pass,
}) {
  const login = async (user) => {
    const result = await request(
      '/api/v1/auth/login',
      'POST',
      { email: user.email, password: user.password },
      { 'x-client-type': 'mobile' },
    );
    return { status: result.status, session: result.body?.data };
  };
  const bearer = (session) => ({ authorization: `Bearer ${session.access_token}`, origin });
  const operator = await createUser('Điều hành Một');
  const second = await createUser('Điều hành Hai');
  const member = await createUser('Đỗ Gia Bảo');
  const outsider = await createUser('100% <b>Người_dùng</b>');

  // Server-side role command.
  const grant = (email, reason = REASON, command = 'grant') =>
    roleCommand(databaseUrl, [command, '--email', email, '--reason', reason]);
  assert.match((await grant('missing@example.test')).output, /ACCOUNT_NOT_FOUND/);
  assert.match((await grant(operator.email, 'ngắn')).output, /REASON_MUST_BE/);
  await query('UPDATE users SET email_verified_at=NULL WHERE id=$1', [operator.id]);
  assert.match((await grant(operator.email)).output, /ACCOUNT_MUST_BE_ACTIVE/);
  await query('UPDATE users SET email_verified_at=now() WHERE id=$1', [operator.id]);
  for (const user of [operator, second]) {
    const granted = await grant(user.email);
    assert.equal(granted.code, 0, granted.output);
    assert(!granted.output.includes(user.email), 'the command must not print the email');
  }
  assert.match((await grant(operator.email)).output, /ROLE_UNCHANGED/);
  pass('admin role command: only ACTIVE verified accounts, reason required, no email in output');

  const auth = bearer((await login(operator)).session);
  const secondAuth = bearer((await login(second)).session);
  const memberSession = (await login(member)).session;
  const memberAuth = bearer(memberSession);
  const get = (path, headers = auth) => request(`/api/v1/admin/${path}`, 'GET', undefined, headers);
  const post = (path, body, headers = auth) =>
    request(`/api/v1/admin/${path}`, 'POST', body, headers);

  for (const path of ['overview', 'users', `users/${operator.id}`, 'audit-logs']) {
    assert.equal((await get(path, {})).status, 401);
    const denied = await get(path, memberAuth);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.data, undefined);
  }
  assert.equal(
    (await post(`users/${outsider.id}/lock`, { reason: REASON, expected_version: 1 }, memberAuth))
      .status,
    403,
  );
  pass('AD-01/AD-02 anonymous and USER callers get nothing from the admin API');

  const search = async (q, extra = '') =>
    (await get(`users?q=${encodeURIComponent(q)}${extra}`)).body.data.items.map((user) => user.id);
  for (const q of ['gia bao', 'GIA BẢO', 'do gia', member.email.toUpperCase()])
    assert.deepEqual(await search(q), [member.id]);
  assert.deepEqual(await search('100%'), [outsider.id]);
  assert.deepEqual(await search('i_d'), [outsider.id], 'wildcards are literal');
  assert.deepEqual(await search('gia bao', '&status=LOCKED'), []);
  const seen = [];
  let cursor;
  do {
    const page = (await get(`users?limit=1${cursor ? `&cursor=${cursor}` : ''}`)).body.data;
    seen.push(...page.items.map((user) => user.id));
    cursor = page.next_cursor;
  } while (cursor);
  const all = (await query('SELECT id FROM users ORDER BY created_at DESC,id DESC')).map(
    (row) => row.id,
  );
  assert.deepEqual(seen, all);
  const admins = (await get('users?role=ADMIN')).body.data.items.map((user) => user.id);
  assert.deepEqual([...admins].sort(), [operator.id, second.id].sort());
  assert.deepEqual(await search('gia bao', '&role=ADMIN'), []);
  assert.deepEqual(await search('gia bao', '&role=USER&verified=true'), [member.id]);
  assert.deepEqual(await search('gia bao', '&verified=false'), []);
  for (const bad of [
    'role=OWNER',
    'verified=1',
    'limit=0',
    'limit=101',
    'limit=1e1',
    'status=BANNED',
    'cursor=abc',
    'sort=email',
    'q=a&q=b',
    `q=${'a'.repeat(101)}`,
  ])
    assert.equal((await get(`users?${bad}`)).status, 400, bad);
  assert(!JSON.stringify((await get('users')).body).match(/password|token|hash|avatar_object_key/));
  pass('account search ignores accents and case, pages without gaps and rejects bad filters');

  const before = (await get(`users/${member.id}`)).body.data;
  assert.equal(before.active_sessions, 1);
  const otherDevice = bearer((await login(member)).session);
  assert.equal((await get(`users/${member.id}`)).body.data.active_sessions, 2);
  assert.equal((await get(`users/${randomUUID()}`)).status, 404);
  for (const body of [
    { expected_version: before.version },
    { reason: 'ngắn', expected_version: before.version },
    { reason: 'x'.repeat(501), expected_version: before.version },
    { reason: REASON },
    { reason: REASON, expected_version: before.version, status: 'ANONYMIZED' },
  ])
    assert.equal((await post(`users/${member.id}/lock`, body)).status, 400);
  const stale = await post(`users/${member.id}/lock`, {
    reason: REASON,
    expected_version: before.version + 5,
  });
  assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
  const locked = await post(`users/${member.id}/lock`, {
    reason: REASON,
    expected_version: before.version,
  });
  assert.equal(locked.status, 200, JSON.stringify(locked.body));
  assert.deepEqual(
    [locked.body.data.status, locked.body.data.active_sessions, locked.body.data.version],
    ['LOCKED', 0, before.version + 1],
  );
  for (const headers of [memberAuth, otherDevice])
    assert.equal((await request('/api/v1/me', 'GET', undefined, headers)).status, 401);
  assert.equal((await login(member)).status, 401);
  assert.equal(
    (
      await request(
        '/api/v1/auth/refresh',
        'POST',
        { refresh_token: memberSession.refresh_token },
        { 'x-client-type': 'mobile' },
      )
    ).status,
    401,
  );
  pass('AD-04 locking ends every session at once and blocks login and refresh');

  assert.equal(
    (
      await post(`users/${member.id}/lock`, {
        reason: REASON,
        expected_version: before.version + 1,
      })
    ).body.error.code,
    'STATE_CONFLICT',
  );
  assert.equal(
    (
      await post(`users/${member.id}/unlock`, {
        reason: REASON,
        expected_version: before.version + 1,
      })
    ).status,
    200,
  );
  assert.equal((await request('/api/v1/me', 'GET', undefined, memberAuth)).status, 401);
  const fresh = await login(member);
  assert.equal(fresh.status, 200);
  assert.equal(
    (await post(`users/${member.id}/revoke-sessions`, { reason: REASON })).body.data
      .active_sessions,
    0,
  );
  assert.equal((await request('/api/v1/me', 'GET', undefined, bearer(fresh.session))).status, 401);
  assert.equal((await login(member)).status, 200, 'revoking sessions does not lock the account');
  pass('AD-05 unlock needs a new login; revoking sessions leaves the account usable');

  for (const id of [operator.id, second.id])
    for (const action of ['lock', 'revoke-sessions']) {
      const denied = await post(`users/${id}/${action}`, {
        reason: REASON,
        ...(action === 'lock' ? { expected_version: 2 } : {}),
      });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.details.reason, 'TARGET_IS_ADMIN');
    }
  pass('AD-06 an administrator cannot act on themselves or another administrator');

  const target = (await get(`users/${outsider.id}`)).body.data;
  const race = await Promise.all(
    [auth, secondAuth].map((headers) =>
      post(
        `users/${outsider.id}/lock`,
        { reason: REASON, expected_version: target.version },
        headers,
      ),
    ),
  );
  assert.deepEqual(race.map((result) => result.status).sort(), [200, 409]);
  pass('AD-07 two administrators racing: one change, one conflict');

  const current = (await get(`users/${outsider.id}`)).body.data;
  await query(
    "ALTER TABLE admin_audit_logs ADD CONSTRAINT test_block CHECK (action<>'USER_UNLOCKED') NOT VALID",
  );
  assert.equal(
    (
      await post(`users/${outsider.id}/unlock`, {
        reason: REASON,
        expected_version: current.version,
      })
    ).status,
    503,
  );
  await query('ALTER TABLE admin_audit_logs DROP CONSTRAINT test_block');
  assert.deepEqual((await get(`users/${outsider.id}`)).body.data, current);
  pass('AD-08 no audit row, no change');

  const hostile = '<script>alert(1)</script>\nxuống dòng';
  assert.equal(
    (
      await post(`users/${outsider.id}/unlock`, {
        reason: hostile,
        expected_version: current.version,
      })
    ).status,
    200,
  );
  const trail = (await get(`audit-logs?target_id=${member.id}`)).body.data.items;
  assert.deepEqual(
    trail.map((entry) => entry.action),
    ['USER_SESSIONS_REVOKED', 'USER_UNLOCKED', 'USER_LOCKED'],
  );
  assert.deepEqual(
    [trail[2].actor.id, trail[2].actor.name, trail[2].target.name, trail[2].reason],
    [operator.id, 'Điều hành Một', 'Đỗ Gia Bảo', REASON],
  );
  assert.match(trail[2].correlation_id, /^[0-9a-f-]{36}$/);
  assert.equal(
    (await get('audit-logs?action=USER_UNLOCKED&limit=1')).body.data.items[0].reason,
    hostile,
  );
  assert.equal(
    (await get(`audit-logs?actor_user_id=${second.id}&target_id=${member.id}`)).body.data.items
      .length,
    0,
  );
  assert.deepEqual(
    (await get('audit-logs?action=ADMIN_GRANTED')).body.data.items.map((entry) => entry.actor.name),
    ['OPERATOR_CLI', 'OPERATOR_CLI'],
  );
  assert.equal(
    (await get('audit-logs?from=2000-01-01T00:00:00Z&to=2000-01-02T00:00:00Z')).body.data.items
      .length,
    0,
  );
  for (const bad of ['action=DROP', 'from=yesterday', 'actor_user_id=1'])
    assert.equal((await get(`audit-logs?${bad}`)).status, 400);
  pass('audit log: who, whom, why and when; filters validated; text stored as text');

  const overview = (await get('overview')).body.data;
  // Anonymized rows are no longer anyone's account, so the totals leave them out.
  assert.equal(
    overview.users.total,
    (await query("SELECT count(*)::int AS n FROM users WHERE status<>'ANONYMIZED'"))[0].n,
  );
  assert.equal(
    overview.users.locked,
    (await query("SELECT count(*)::int AS n FROM users WHERE status='LOCKED'"))[0].n,
  );
  assert.equal(overview.services.identity, 'up');
  assert.equal((await grant(second.email, REASON, 'revoke')).code, 0);
  assert.equal((await get('users', secondAuth)).status, 403);
  pass('AD-03 a demoted administrator loses access on the next request');
}
