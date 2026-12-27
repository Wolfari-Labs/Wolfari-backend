// POI-CURATION: combines rule decisions with the hand decisions of data/poi/curation (pure, no I/O).
import { createHash } from 'node:crypto';
import { closedPreferredTimes, decideProfiles, mergeProfiledEntities, planningRows, readProfiles } from './planning.mjs';
import { compileRules, decide } from './rules.mjs';
import { entitySearchText } from './text.mjs';

const RELATIONS = new Set(['SAME', 'ACCESS_POINT', 'COMPONENT']);
const STATUSES = new Set(['ELIGIBLE', 'REVIEW', 'EXCLUDED']);
const ROLES = new Set(['DESTINATION', 'SERVICE', 'ACCESS', 'UNKNOWN']);
const REVIEWER = /^[a-z-]+:(\d{4}-\d{2}-\d{2})$/;
export const pairId = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const splitNames = (value) => value.split('|').map((name) => name.trim()).filter(Boolean);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function reviewedOn(record, where) {
  const date = REVIEWER.exec(record.decided_by)?.[1];
  if (!date) throw new Error(`${where}: decided_by phải có dạng <người hoặc cách duyệt>:YYYY-MM-DD.`);
  return `${date}T00:00:00.000Z`;
}

/** Rows of reviewed.csv that still describe a record of this snapshot; the others need reading again. */
export function currentReviews(rows, reviewed) {
  const names = new Map(rows.map((row) => [row.key, row.name_vi]));
  return reviewed.filter((item) => names.get(item.wolfari_key) === item.catalogue_name);
}

/**
 * Builds a release. `files` holds the parsed decision files: rules, entities, members, pairs, roles, reviewed,
 * coordinates, planning (with the province `bounds`) and approval.
 * Precedence for one record: place profile, then hand role, then its entity's canonical record, then a
 * read-and-left-out row of reviewed.csv, then the rules. A stale reviewed row is ignored, so the rules
 * decide again. An approval then turns every record still in REVIEW into an offered one.
 */
export function buildRelease(rows, files) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const known = (key, name, where) => {
    const row = byKey.get(key);
    if (!row) throw new Error(`${where}: ${key} không có trong nhóm du lịch của snapshot.`);
    if (row.name_vi !== name) throw new Error(`${where}: tên của ${key} đã đổi thành "${row.name_vi}"; duyệt lại dòng này.`);
    return row;
  };
  const compiled = compileRules(files.rules, files.businesses);
  const ruleDate = `${files.rules.version}T00:00:00.000Z`;
  const decisions = new Map();
  for (const row of rows) {
    const decision = decide(row, compiled);
    if (decision) decisions.set(row.key, { ...decision, decided_at: ruleDate });
  }

  const hand = new Set();
  for (const role of files.roles) {
    const row = known(role.wolfari_key, role.catalogue_name, 'roles.csv');
    if (hand.has(row.key)) throw new Error(`roles.csv: ${row.key} xuất hiện hai lần.`);
    if (!STATUSES.has(role.explore_status) || !ROLES.has(role.role) || !role.reason || !role.note)
      throw new Error(`roles.csv: ${row.key} thiếu hoặc sai trạng thái, vai trò, lý do.`);
    if (role.explore_status === 'EXCLUDED' && row.tier <= 3)
      throw new Error(`roles.csv: ${row.key} là điểm golden, không được loại.`);
    hand.add(row.key);
    const automatic = decisions.get(row.key);
    decisions.set(row.key, {
      explore_status: role.explore_status, role: role.role, reasons: [role.reason], method: 'hand_review',
      evidence: { note: role.note, ...(automatic ? { rule_decision: `${automatic.explore_status} ${automatic.reasons[0]}` } : {}) },
      decided_by: role.decided_by, decided_at: reviewedOn(role, 'roles.csv'),
    });
  }

  // A wrong pin is corrected in the decision itself, so it is versioned and rolled back with it.
  const moved = new Set();
  for (const item of files.coordinates ?? []) {
    const row = known(item.wolfari_key, item.catalogue_name, 'coordinates.csv');
    const [latitude, longitude] = [Number(item.latitude), Number(item.longitude)];
    if (moved.has(row.key)) throw new Error(`coordinates.csv: ${row.key} xuất hiện hai lần.`);
    if (!hand.has(row.key) || decisions.get(row.key).explore_status === 'EXCLUDED')
      throw new Error(`coordinates.csv: ${row.key} cần một dòng không bị loại trong roles.csv.`);
    if (row.tier <= 3) throw new Error(`coordinates.csv: ${row.key} là điểm golden; sửa trong danang_golden.overrides.csv.`);
    if (!(latitude > 8 && latitude < 23.5 && longitude > 102 && longitude < 110) || !/^\d{2}$/.test(item.province_code) || !item.address || !item.source)
      throw new Error(`coordinates.csv: ${row.key} thiếu hoặc sai tọa độ, tỉnh, địa chỉ, nguồn.`);
    reviewedOn(item, 'coordinates.csv');
    moved.add(row.key);
    decisions.get(row.key).evidence.location = {
      latitude, longitude, province_code: item.province_code, address: item.address, source: item.source,
      decided_by: item.decided_by, replaces: { latitude: row.latitude, longitude: row.longitude },
    };
  }

  const read = new Set();
  for (const item of currentReviews(rows, files.reviewed ?? [])) {
    const row = byKey.get(item.wolfari_key);
    if (hand.has(row.key) || read.has(row.key)) throw new Error(`reviewed.csv: ${row.key} đã có quyết định khác.`);
    if (!item.reason) throw new Error(`reviewed.csv: ${row.key} thiếu lý do.`);
    if (row.tier <= 3) throw new Error(`reviewed.csv: ${row.key} là điểm golden, không được loại.`);
    read.add(row.key);
    const automatic = decisions.get(row.key);
    decisions.set(row.key, {
      explore_status: 'EXCLUDED', role: automatic?.role ?? 'UNKNOWN', reasons: [item.reason], method: 'hand_review',
      evidence: automatic ? { rule_decision: `${automatic.explore_status} ${automatic.reasons[0]}` } : {},
      decided_by: item.decided_by, decided_at: reviewedOn(item, 'reviewed.csv'),
    });
  }

  const entities = new Map();
  for (const entity of files.entities) {
    if (entities.has(entity.entity_id)) throw new Error(`entities.csv: ${entity.entity_id} xuất hiện hai lần.`);
    entities.set(entity.entity_id, { ...entity, aliases: splitNames(entity.aliases), same: [] });
  }
  const members = new Map();
  for (const member of files.members) {
    const row = known(member.wolfari_key, member.catalogue_name, 'members.csv');
    const entity = entities.get(member.entity_id);
    if (!entity) throw new Error(`members.csv: không có thực thể ${member.entity_id}.`);
    if (members.has(row.key)) throw new Error(`members.csv: ${row.key} thuộc hai thực thể.`);
    if (!RELATIONS.has(member.relation) || !member.reason) throw new Error(`members.csv: ${row.key} thiếu quan hệ hoặc lý do.`);
    if (member.relation === 'SAME') entity.same.push(row);
    members.set(row.key, {
      entity_id: member.entity_id, wolfari_key: row.key, relation: member.relation,
      method: member.evidence.includes('wikidata=') ? 'external_identifier' : 'pair_review',
      evidence: { reason: member.reason, facts: member.evidence },
      decided_by: member.decided_by, decided_at: reviewedOn(member, 'members.csv'),
    });
  }

  const profiles = readProfiles(files.planning ?? [], byKey, files.bounds);
  mergeProfiledEntities(profiles, entities, members, byKey);
  decideProfiles(profiles, decisions, byKey);
  const profiled = new Set(profiles.flatMap((profile) => [profile.key, ...(profile.duplicates ?? []).map((row) => row.key)]));

  for (const pair of files.pairs) {
    known(pair.key_a, pair.name_a, 'pairs.csv');
    known(pair.key_b, pair.name_b, 'pairs.csv');
    if (!['KEEP_SEPARATE', 'UNSURE'].includes(pair.decision) || !pair.reason) throw new Error(`pairs.csv: ${pair.key_a} thiếu kết luận hoặc lý do.`);
    const [a, b] = [members.get(pair.key_a), members.get(pair.key_b)];
    if (a?.relation === 'SAME' && b?.relation === 'SAME' && a.entity_id === b.entity_id)
      throw new Error(`pairs.csv: ${pair.key_a} và ${pair.key_b} được giữ riêng nhưng members.csv hoặc planning lại gộp.`);
  }

  for (const entity of entities.values()) {
    const canonical = members.get(entity.canonical_key);
    if (canonical?.entity_id !== entity.entity_id || canonical.relation !== 'SAME')
      throw new Error(`entities.csv: mã chính của ${entity.entity_id} phải là thành viên SAME của chính nó.`);
    const row = byKey.get(entity.canonical_key);
    const golden = entity.same.find((member) => member.tier <= 3);
    if (golden && row.tier > 3) throw new Error(`entities.csv: ${entity.entity_id} phải lấy mã golden ${golden.key} làm mã chính.`);
    entity.search_text = entitySearchText([entity.name_vi, entity.name_en, ...entity.aliases,
      ...entity.same.flatMap((member) => [member.name_vi, member.name_en, ...member.aliases])]);
    // The reader filters each record by its own status, so every record of one card needs the same one.
    // The other records of a profiled place are left out on purpose: its main record always speaks.
    if (entity.same.length < 2 || profiled.has(entity.canonical_key)) continue;
    const rank = (member) => ({ ELIGIBLE: 0, REVIEW: 2, EXCLUDED: 3 })[decisions.get(member.key)?.explore_status] ?? 1;
    const lead = hand.has(row.key) ? row : [row, ...entity.same].reduce((best, member) => (rank(member) < rank(best) ? member : best));
    const shared = decisions.get(lead.key);
    for (const member of entity.same) {
      if (member === lead || decisions.get(member.key)?.explore_status === shared?.explore_status) continue;
      if (!shared) { decisions.delete(member.key); continue; }
      decisions.set(member.key, {
        explore_status: shared.explore_status, role: shared.role, reasons: ['same_entity', ...shared.reasons], method: 'entity',
        evidence: { entity_id: entity.entity_id, decided_from: lead.key }, decided_by: 'rule:same_entity', decided_at: ruleDate,
      });
    }
  }

  if (files.approval) approveReview(decisions, files.approval);

  const release = {
    curation: [...decisions].map(([wolfari_key, decision]) => ({ wolfari_key, ...decision })).sort((a, b) => byText(a.wolfari_key, b.wolfari_key)),
    entities: [...entities.values()].map(({ entity_id, canonical_key, name_vi, name_en, aliases, search_text }) =>
      ({ entity_id, canonical_key, name_vi, name_en: name_en || null, aliases, search_text })).sort((a, b) => byText(a.entity_id, b.entity_id)),
    members: [...members.values()].sort((a, b) => byText(a.wolfari_key, b.wolfari_key)),
    planning: planningRows(profiles),
    ...(files.approval ? { approval: files.approval } : {}),
  };
  return release;
}

/** The approval covers the queue as it stands. It never claims a survey and leaves EXCLUDED alone. */
function approveReview(decisions, { approved_by, approved_on, scope, basis }) {
  if (!approved_by || !/^\d{4}-\d{2}-\d{2}$/.test(approved_on) || !scope || !basis)
    throw new Error('approval.json: cần approved_by, approved_on (YYYY-MM-DD), scope và basis.');
  for (const decision of decisions.values())
    if (decision.explore_status === 'REVIEW')
      Object.assign(decision, {
        explore_status: 'ELIGIBLE', evidence: { ...decision.evidence, approved_from: 'REVIEW' },
        decided_by: `person:${approved_on}`, decided_at: `${approved_on}T00:00:00.000Z`,
      });
}

/** Corrected locations, copied to the manifest because the reader needs the short list on every request. */
export const movedPlaces = (release) => release.curation.flatMap(({ wolfari_key, evidence: { location } }) => (location
  ? [{ wolfari_key, latitude: location.latitude, longitude: location.longitude, province_code: location.province_code, address: location.address }] : []));

/** Same content always gives the same hash; key order inside objects does not matter. */
export function contentHash(release) {
  const stable = (value) => Array.isArray(value) ? value.map(stable)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value;
  return createHash('sha256')
    .update(JSON.stringify(stable({ curation: release.curation, entities: release.entities, members: release.members,
      // Releases built before these parts existed keep their hash.
      ...(release.hours?.length ? { hours: release.hours } : {}),
      ...(release.planning?.length ? { planning: release.planning } : {}),
      ...(release.approval ? { approval: release.approval } : {}) }))).digest('hex');
}

export function releaseCounts(release) {
  const tally = (list, field) => list.reduce((all, item) => ({ ...all, [item[field]]: (all[item[field]] ?? 0) + 1 }), {});
  return {
    curation: release.curation.length, status: tally(release.curation, 'explore_status'), method: tally(release.curation, 'method'),
    entities: release.entities.length, members: release.members.length, relation: tally(release.members, 'relation'),
    hours: tally(release.hours ?? [], 'source'),
    planning: tally((release.planning ?? []).filter((row) => row.main_key === null), 'province_code'),
    planning_duplicates: (release.planning ?? []).filter((row) => row.main_key !== null).length,
    approved_from_review: release.curation.filter((item) => item.evidence.approved_from).length,
  };
}

/** Problems that must block a release, as readable lines. `rows` are the tourism rows of the snapshot. */
export function releaseProblems(release, rows) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const members = new Map(release.members.map((member) => [member.wolfari_key, member]));
  const status = new Map(release.curation.map((decision) => [decision.wolfari_key, decision]));
  const entities = new Map(release.entities.map((entity) => [entity.entity_id, entity]));
  const planning = new Map((release.planning ?? []).map((row) => [row.wolfari_key, row]));
  const problems = [];
  for (const { wolfari_key, explore_status, method } of release.curation) {
    const row = byKey.get(wolfari_key);
    if (!row) problems.push(`${wolfari_key}: quyết định cho mã không có trong snapshot`);
    else if (explore_status === 'EXCLUDED' && row.tier <= 3) problems.push(`${wolfari_key}: điểm golden bị loại`);
    else if (explore_status === 'EXCLUDED' && method === 'rule' && (row.photos.some((p) => p.role === 'hero') || Object.keys(row.links).length))
      problems.push(`${wolfari_key}: quy tắc loại mã có ảnh hoặc định danh`);
  }
  for (const member of release.members) {
    if (!byKey.has(member.wolfari_key)) problems.push(`${member.wolfari_key}: thành viên không có trong snapshot`);
    const entity = entities.get(member.entity_id);
    if (!entity) { problems.push(`${member.wolfari_key}: thực thể ${member.entity_id} không tồn tại`); continue; }
    const main = planning.get(member.wolfari_key)?.main_key;
    if (main ? entity.canonical_key !== main : member.relation === 'SAME' && status.get(member.wolfari_key)?.explore_status !== status.get(entity.canonical_key)?.explore_status)
      problems.push(`${member.wolfari_key}: trạng thái khác mã chính ${entity.canonical_key}`);
  }
  for (const entity of release.entities) {
    const canonical = members.get(entity.canonical_key);
    if (canonical?.entity_id !== entity.entity_id || canonical.relation !== 'SAME')
      problems.push(`${entity.entity_id}: mã chính không phải thành viên SAME của chính nó`);
    if (!entity.search_text || /[^\p{L}\p{N} |]/u.test(entity.search_text) || entity.search_text !== entity.search_text.toLowerCase())
      problems.push(`${entity.entity_id}: search_text chưa chuẩn hóa`);
  }
  for (const { wolfari_key, main_key } of planning.values()) {
    const offered = status.get(wolfari_key)?.explore_status === 'ELIGIBLE';
    if (main_key === null ? !offered : planning.get(main_key)?.main_key !== null)
      problems.push(`${wolfari_key}: hồ sơ địa điểm không có mã chính đang hiện`);
    if (main_key !== null && offered && byKey.get(wolfari_key)?.tier > 3) problems.push(`${wolfari_key}: mã trùng của ${main_key} vẫn hiện`);
  }
  if (release.approval && release.curation.some((item) => item.explore_status === 'REVIEW')) problems.push('release đã duyệt vẫn còn mã REVIEW');
  problems.push(...closedPreferredTimes(release.planning ?? [], release.hours ?? []));
  return problems;
}
