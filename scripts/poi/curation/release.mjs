// POI-CURATION: release storage in travel_db. Loading, checking and switching are separate steps, so
// a release is never visible before it has been verified.
import { contentHash, movedPlaces } from './entities.mjs';

const TABLES = {
  curation: ['poi_curation', `wolfari_key text, explore_status text, role text, reasons text[], method text, evidence jsonb,
    decided_by text, decided_at timestamptz`],
  entities: ['poi_entities', 'entity_id text, canonical_key text, name_vi text, name_en text, aliases text[], search_text text'],
  members: ['poi_entity_members', `entity_id text, wolfari_key text, relation text, method text, evidence jsonb,
    decided_by text, decided_at timestamptz`],
  hours: ['poi_hours', 'wolfari_key text, hours text, windows jsonb, source text, reference text, collected_on date'],
  planning: ['poi_planning', `wolfari_key text, main_key text, province_code text, priority smallint, area text, duration_min integer,
    hours text, windows jsonb, preferred jsonb, season smallint[], meals text[], indoor boolean, ticket_vnd_min bigint, ticket_vnd_max bigint,
    tip text, source text, decided_by text`],
};
export const PARTS = Object.keys(TABLES);
const columnsOf = (definition) => definition.split(/,(?![^(]*\))/).map((part) => part.trim().split(/\s+/)[0]).join(', ');
const ORDER = { curation: 'wolfari_key', entities: 'entity_id', members: 'wolfari_key', hours: 'wolfari_key', planning: 'wolfari_key' };
const BATCH = 5000;

async function transaction(client, work) {
  await client.query('BEGIN');
  try {
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function findRelease(client, id) {
  return (await client.query('SELECT id, snapshot_id, manifest, is_active, activated_at, approved_by, approved_on::text AS approved_on FROM poi_curation_releases WHERE id = $1', [id])).rows[0];
}

/** The manifest names the snapshot it was built for; any other active snapshot is refused. */
export async function assertSnapshot(client, manifest) {
  const active = (await client.query('SELECT id, version FROM poi_snapshots WHERE is_active')).rows[0];
  if (active?.id !== manifest.snapshot.id)
    throw new Error(`Release ${manifest.release} dựng cho snapshot ${manifest.snapshot.version}, nhưng snapshot đang active là ${active?.version ?? '(không có)'}. Chạy lại build.`);
}

/** Inserts the release, inactive. Loading the same release again changes nothing. */
export async function loadRelease(client, manifest, release) {
  await assertSnapshot(client, manifest);
  return transaction(client, async () => {
    const created = await client.query(
      'INSERT INTO poi_curation_releases(id, snapshot_id, manifest, approved_by, approved_on) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING',
      [manifest.release, manifest.snapshot.id, manifest, manifest.approval?.approved_by ?? null, manifest.approval?.approved_on ?? null]);
    if (!created.rowCount) {
      const existing = await findRelease(client, manifest.release);
      if (existing.manifest.content_sha256 !== manifest.content_sha256)
        throw new Error(`Release ${manifest.release} đã có trong DB với nội dung khác.`);
      return { loaded: false };
    }
    for (const part of PARTS) {
      const [table, definition] = TABLES[part];
      const columns = columnsOf(definition);
      for (let i = 0; i < release[part].length; i += BATCH)
        await client.query(
          `INSERT INTO ${table}(release_id, ${columns}) SELECT $1, ${columns} FROM jsonb_to_recordset($2::jsonb) AS r(${definition})`,
          [manifest.release, JSON.stringify(release[part].slice(i, i + BATCH))]);
    }
    return { loaded: true };
  });
}

/** Release content as stored, in the shape of the built files. */
export async function readRelease(client, id) {
  const release = {};
  for (const part of PARTS) {
    const [table, definition] = TABLES[part];
    const { rows } = await client.query(
      `SELECT ${columnsOf(definition).replace('collected_on', 'collected_on::text AS collected_on')} FROM ${table} WHERE release_id = $1 ORDER BY ${ORDER[part]} COLLATE "C"`, [id]);
    release[part] = rows.map((row) => ({
      ...row, ...(row.decided_at ? { decided_at: row.decided_at.toISOString() } : {}),
      // The driver returns bigint as text.
      ...(row.ticket_vnd_min ? { ticket_vnd_min: Number(row.ticket_vnd_min), ticket_vnd_max: Number(row.ticket_vnd_max) } : {}),
    }));
  }
  const { approval } = (await findRelease(client, id)).manifest;
  if (approval) release.approval = approval;
  return release;
}

/** Differences between the database and the built files, plus keys that no longer resolve. */
export async function storedProblems(client, manifest) {
  const stored = await findRelease(client, manifest.release);
  if (!stored) return [`Release ${manifest.release} chưa được nạp.`];
  const problems = [];
  if (stored.snapshot_id !== manifest.snapshot.id) problems.push('snapshot trong DB khác manifest');
  if (stored.approved_by !== (manifest.approval?.approved_by ?? null) || stored.approved_on !== (manifest.approval?.approved_on ?? null))
    problems.push('người duyệt hoặc ngày duyệt trong DB khác manifest');
  const content = await readRelease(client, manifest.release);
  if (contentHash(content) !== manifest.content_sha256) problems.push('nội dung trong DB khác tệp đã dựng');
  // jsonb does not keep key order, so the values are compared.
  const places = (list) => JSON.stringify(list.map((p) => [p.wolfari_key, p.latitude, p.longitude, p.province_code, p.address]));
  if (places(stored.manifest.moved ?? []) !== places(movedPlaces(content)))
    problems.push('danh sách tọa độ sửa trong manifest khác các quyết định');
  const orphans = await client.query(
    `SELECT count(*)::int AS n FROM (
       SELECT wolfari_key FROM poi_curation WHERE release_id = $1
       UNION SELECT wolfari_key FROM poi_entity_members WHERE release_id = $1
       UNION SELECT canonical_key FROM poi_entities WHERE release_id = $1
       UNION SELECT wolfari_key FROM poi_hours WHERE release_id = $1
       UNION SELECT wolfari_key FROM poi_planning WHERE release_id = $1) k
     WHERE NOT EXISTS (SELECT 1 FROM pois p WHERE p.snapshot_id = $2 AND p.wolfari_key = k.wolfari_key)`,
    [manifest.release, manifest.snapshot.id]);
  if (orphans.rows[0].n) problems.push(`${orphans.rows[0].n} mã không có trong snapshot`);
  return problems;
}

/** Moves the active flag to `id`, or clears it when `id` is null. Returns the previous release id. */
export async function switchRelease(client, snapshotId, id) {
  const previous = await transaction(client, async () => {
    // Serialise concurrent switches; readers are not blocked.
    await client.query('LOCK TABLE poi_curation_releases IN SHARE ROW EXCLUSIVE MODE');
    const current = (await client.query('SELECT id FROM poi_curation_releases WHERE snapshot_id = $1 AND is_active', [snapshotId])).rows[0]?.id ?? null;
    if (current === id) return current;
    await client.query('UPDATE poi_curation_releases SET is_active = false WHERE snapshot_id = $1 AND is_active', [snapshotId]);
    if (id !== null) {
      const { rowCount } = await client.query(
        'UPDATE poi_curation_releases SET is_active = true, activated_at = now() WHERE id = $1 AND snapshot_id = $2', [id, snapshotId]);
      if (!rowCount) throw new Error(`Release ${id} không thuộc snapshot đang active.`);
    }
    return current;
  });
  for (const table of ['poi_curation_releases', 'poi_curation', 'poi_entities', 'poi_entity_members', 'poi_hours', 'poi_planning'])
    await client.query(`ANALYZE ${table}`);
  return previous;
}
