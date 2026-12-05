import { createHash } from 'node:crypto';
import { DSS_POLICY } from '@wolfari/dss-core';
import { officialParserVersion } from './dss-official-hours.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const digest = /^[0-9a-f]{64}$/;
const sortedWindows = (windows) =>
  [...windows].sort(
    (a, b) =>
      a.weekday - b.weekday || a.start_minute - b.start_minute || a.end_minute - b.end_minute,
  );

function normalizedHours(parsed) {
  if (
    !parsed ||
    parsed.status !== 'SOURCE_SUPPORTED' ||
    !Array.isArray(parsed.weekly) ||
    !Array.isArray(parsed.exceptions) ||
    !parsed.raw ||
    parsed.timezone !== DSS_POLICY.timezone ||
    parsed.parser_version !== officialParserVersion
  )
    throw Error('Unsupported official parser receipt');
  const windows = [];
  for (const { day, opens, closes, end_day_offset: overnight } of parsed.weekly) {
    if (
      !Number.isInteger(day) ||
      day < 1 ||
      day > 7 ||
      !Number.isInteger(opens) ||
      opens < 0 ||
      opens >= 1440 ||
      !Number.isInteger(closes) ||
      closes < 0 ||
      closes > 1440 ||
      opens === closes ||
      overnight !== Number(closes < opens)
    )
      throw Error('Invalid receipt weekly interval');
    windows.push({ weekday: day, start_minute: opens, end_minute: overnight ? 1440 : closes });
    if (overnight && closes > 0)
      windows.push({ weekday: (day % 7) + 1, start_minute: 0, end_minute: closes });
  }
  for (const e of parsed.exceptions) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(e.date) ||
      !Array.isArray(e.windows) ||
      e.windows.some(
        (w) =>
          !Number.isInteger(w.start_minute) ||
          !Number.isInteger(w.end_minute) ||
          w.start_minute < 0 ||
          w.end_minute > 1440 ||
          w.start_minute >= w.end_minute,
      )
    )
      throw Error('Invalid receipt exception');
  }
  return {
    raw: parsed.raw,
    kind: 'ACCESS',
    timezone: parsed.timezone,
    parser_version: parsed.parser_version,
    windows: sortedWindows(windows),
    exceptions: parsed.exceptions,
  };
}

export function registeredClaims(receipts, registryText, asOf) {
  if (!Number.isFinite(Date.parse(asOf))) throw Error('Expected an as-of instant');
  const registry = JSON.parse(registryText);
  const checked = new Set();
  const claims = [];
  for (const row of receipts) {
    const r = row.result;
    if (row.state !== 'DONE' || r?.status !== 'SOURCE_SUPPORTED' || r.field !== 'access_hours')
      continue;
    const job = registry.operators.find(
      (candidate) =>
        candidate.wolfari_key === r.wolfari_key &&
        candidate.region === r.region &&
        candidate.url === r.url &&
        candidate.field === r.field,
    );
    if (
      !job ||
      r.revision !== row.revision ||
      !r.revision ||
      !digest.test(r.response_sha256) ||
      !Number.isFinite(Date.parse(r.fetched_at)) ||
      Date.parse(r.fetched_at) > Date.parse(asOf)
    )
      throw Error('Untrusted operator receipt');
    const expected = sha(
      JSON.stringify([{ ...job, field: 'access_hours' }, r.revision, sha(registryText)]),
    );
    if (row.k !== expected || checked.has(expected))
      throw Error('Invalid or duplicate job identity');
    checked.add(expected);
    claims.push({
      key: job.wolfari_key,
      region: job.region,
      value: normalizedHours(r.value),
      evidence: {
        source: 'official_operator',
        record_id: job.url,
        revision: r.revision,
        license: null,
        attribution: job.attribution,
        fetched_at: r.fetched_at,
        evidence_hash: r.response_sha256,
      },
      stale: Date.parse(asOf) - Date.parse(r.fetched_at) > DSS_POLICY.hoursRefreshMs,
    });
  }
  return claims;
}

function equivalent(a, b) {
  return JSON.stringify(sortedWindows(a.windows)) === JSON.stringify(sortedWindows(b.windows));
}

export async function applyOfficialHours(db, claims) {
  await db.run('ALTER TABLE field_evidence ADD COLUMN official_evidence JSON');
  const find = await db.prepare(
    'SELECT planning_facts::VARCHAR AS facts FROM catalog WHERE wolfari_key=$1 AND province_code=$2',
  );
  const save = await db.prepare(
    'UPDATE catalog SET planning_facts=$1::JSON WHERE wolfari_key=$2 AND province_code=$3',
  );
  const append =
    await db.prepare(`INSERT INTO field_evidence (wolfari_key,source_id,source,source_release,kind,raw,status,normalized,official_evidence)
    VALUES($1,$2,'official_operator',$3,'ACCESS',$4,'SOURCE_SUPPORTED',$5,$6::JSON)`);
  let affected = 0;
  for (const claim of claims) {
    find.bindVarchar(1, claim.key);
    find.bindVarchar(2, claim.region);
    const found = (await find.runAndReadAll()).getRowObjects();
    if (found.length !== 1) throw Error('Operator key outside pinned catalog or province');
    const facts = JSON.parse(found[0].facts);
    const old = facts.hours;
    if (old.origin !== 'PROVIDER') throw Error('Cannot replace non-provider fact');
    const conflict =
      old.status === 'CONFLICT' ||
      (old.status === 'SOURCE_SUPPORTED' &&
        old.value &&
        (!equivalent(old.value, claim.value) ||
          old.value.exceptions.some((previous) => {
            const next = claim.value.exceptions.find((e) => e.date === previous.date);
            return !next || JSON.stringify(previous.windows) !== JSON.stringify(next.windows);
          })));
    facts.hours = {
      value: conflict ? null : claim.value,
      origin: 'PROVIDER',
      status: conflict ? 'CONFLICT' : 'SOURCE_SUPPORTED',
      evidence: conflict ? null : claim.evidence,
      stale: conflict ? null : claim.stale,
    };
    save.bindVarchar(1, JSON.stringify(facts));
    save.bindVarchar(2, claim.key);
    save.bindVarchar(3, claim.region);
    await save.run();
    [
      claim.key,
      claim.evidence.record_id,
      claim.evidence.revision,
      claim.value.raw,
      JSON.stringify(claim.value),
      JSON.stringify(claim.evidence),
    ].forEach((s, i) => append.bindVarchar(i + 1, s));
    await append.run();
    affected++;
  }
  return affected;
}
