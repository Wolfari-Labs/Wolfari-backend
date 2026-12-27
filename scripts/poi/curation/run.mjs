#!/usr/bin/env node
// POI-CURATION (docs/architecture/poi-curation.md): reversible explore and entity decisions for the
// active POI snapshot. Decisions live in data/poi/curation; build output goes to
// .local/poi/curation/<release>. pois is never changed.
//   candidates  audit review queues with Overture signals, as CSV (needs --parquet)
//   build       rules + hand decisions → release files and manifest
//   report      map lists before/after, landmark names, rows pushed out of a top 10
//   sample      seeded sample of one status to read by hand (--status, --count, --seed)
//   coverage    duration, hours, alias, photo, verified coordinates and place profiles per province
//   load        insert the release, inactive; running it again changes nothing
//   verify      compare the database with the files and check invariants
//   activate    make the release active for its snapshot
//   rollback    return to --to <release>, or to no curation (--to none, the default)
// Usage: node scripts/poi/curation/run.mjs <step> [--release <id>] [--env <travel .env>] [--parquet <file>]
//        [--status EXCLUDED] [--count 150] [--seed a] [--to <release>|none]
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { root } from '../../config.mjs';
import { safeError } from '../../migrations.mjs';
import { parseCsv, serializeCsv } from '../csv.mjs';
import { DEFAULT_ENV, connectTravel, travelUrl } from '../poi-db.mjs';
import { buildRelease, contentHash, currentReviews, movedPlaces, releaseCounts, releaseProblems } from './entities.mjs';
import { AUDIT_COUNTS, buildQueues, queueCounts } from './queues.mjs';
import { compileRules } from './rules.mjs';
import { hoursRows } from './hours.mjs';
import { profiledKeys } from './planning.mjs';
import { PARTS, assertSnapshot, loadRelease, storedProblems, switchRelease } from './release.mjs';
import { coverage, farMoves, indexRelease, landmarkReport, mapReport, profileCoverage, sample } from './report.mjs';
import { activeInputs, attachOverture, provinceBounds, readBusinesses, readMisfiledWorship, readRows, sha256File } from './source.mjs';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    env: { type: 'string', default: DEFAULT_ENV },
    release: { type: 'string' },
    parquet: { type: 'string', default: resolve(root, '.local/poi/overture/raw-vn-bbox-2026-10-21.0.parquet') },
    status: { type: 'string', default: 'EXCLUDED' },
    count: { type: 'string', default: '150' },
    seed: { type: 'string', default: 'a' },
    to: { type: 'string', default: 'none' },
  },
});
const DATA = resolve(root, 'data/poi/curation');
const WORK = resolve(root, '.local/poi/curation');
const FILES = ['rules.json', 'businesses.json', 'entities.csv', 'members.csv', 'pairs.csv', 'roles.csv', 'reviewed.csv', 'coordinates.csv', 'hours.csv', 'approval.json'];

const csv = async (name) => parseCsv(await readFile(resolve(DATA, name), 'utf8')).records;
async function decisionFiles() {
  const [entities, members, pairs, roles, reviewed, coordinates] = await Promise.all(['entities.csv', 'members.csv', 'pairs.csv', 'roles.csv', 'reviewed.csv', 'coordinates.csv'].map(csv));
  const json = async (name) => JSON.parse(await readFile(resolve(DATA, name), 'utf8'));
  const approval = existsSync(resolve(DATA, 'approval.json')) ? await json('approval.json') : undefined;
  return { rules: await json('rules.json'), businesses: await json('businesses.json'), entities, members, pairs, roles, reviewed, coordinates, approval,
    planning: await Promise.all((await planningFiles()).map(async (name) => ({ name, ...parseCsv(await readFile(resolve(DATA, 'planning', name), 'utf8')) }))) };
}
/** One file per province that has been profiled; a missing folder means none. */
const planningFiles = async () => (existsSync(resolve(DATA, 'planning')) ? await readdir(resolve(DATA, 'planning')) : []).filter((name) => name.endsWith('.csv')).sort();
async function inputHashes() {
  const names = [...FILES, ...(await planningFiles()).map((name) => `planning/${name}`)].filter((name) => existsSync(resolve(DATA, name)));
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await sha256File(resolve(DATA, name))])));
}

async function writeAll(folder, files) {
  await mkdir(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(resolve(folder, name), content);
}
/** Release named by --release, or the most recently built one. */
async function builtRelease() {
  let id = args.release;
  if (!id) {
    const latest = resolve(WORK, 'latest');
    if (!existsSync(latest)) throw new Error('Chưa có release nào được dựng; chạy corepack pnpm poi:curation build.');
    id = (await readFile(latest, 'utf8')).trim();
  }
  const folder = resolve(WORK, id);
  if (!existsSync(folder)) throw new Error(`Không có release ${id} trong .local/poi/curation; đã có: ${(await readdir(WORK).catch(() => [])).filter((name) => name !== 'latest').join(', ') || 'chưa có'}.`);
  const manifest = JSON.parse(await readFile(resolve(folder, 'manifest.json'), 'utf8'));
  const release = {};
  if (manifest.approval) release.approval = manifest.approval;
  for (const part of PARTS)
    // Releases built before hours or profiles existed have no file for them.
    release[part] = (existsSync(resolve(folder, `${part}.ndjson`)) ? await readFile(resolve(folder, `${part}.ndjson`), 'utf8') : '').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  if (contentHash(release) !== manifest.content_sha256) throw new Error(`Tệp của release ${id} đã bị sửa sau khi dựng; chạy lại build.`);
  return { folder, manifest, release };
}

async function candidates(client) {
  const rows = await readRows(client, await activeInputs(client));
  const queues = buildQueues(rows);
  const counts = queueCounts(rows, queues);
  console.table(Object.keys(AUDIT_COUNTS).map((name) => ({ name, now: counts[name], audit: AUDIT_COUNTS[name], same: counts[name] === AUDIT_COUNTS[name] })));
  const wanted = rows.filter((row) => queues.union.has(row.key));
  await attachOverture(wanted, args.parquet);
  const header = ['wolfari_key', 'name_vi', 'category', 'province', 'queues', 'confidence', 'has_photo', 'overture_category', 'website', 'phone', 'social', 'brand', 'address'];
  const names = ['keyword', 'pileup', 'near', 'identifier'];
  const byKey = new Map(rows.map((row) => [row.key, row]));
  await writeAll(WORK, {
    'candidates.csv': serializeCsv(header, wanted.map((row) => ({
      wolfari_key: row.key, name_vi: row.name_vi, category: row.category, province: row.province,
      queues: names.filter((name) => queues[name].has(row.key)).join('|'), confidence: row.confidence,
      has_photo: row.photos.length > 0, overture_category: row.source.path ?? row.source.basic, website: row.source.website,
      phone: row.source.phone, social: row.source.social, brand: row.source.brand, address: row.address,
    }))),
    'candidate-pairs.csv': serializeCsv(['key_a', 'name_a', 'key_b', 'name_b', 'meters', 'kind'], [...queues.idPairs, ...queues.pairs].map((pair) => ({
      key_a: pair.a, name_a: byKey.get(pair.a).name_vi, key_b: pair.b, name_b: byKey.get(pair.b).name_vi, meters: Math.round(pair.meters), kind: pair.kind,
    }))),
  });
  console.log(`Đã ghi ${wanted.length} mã và ${queues.idPairs.length + queues.pairs.length} cặp vào ${WORK}`);
}

/** Records outside the tourism group that the rules leave out. */
async function otherGroups(client, inputs, files) {
  const compiled = compileRules(files.rules, files.businesses);
  const misfiled = await readMisfiledWorship(client, inputs, compiled);
  const businesses = await readBusinesses(client, inputs, compiled, new Set(misfiled.map((row) => row.key)));
  return { rows: [...misfiled, ...businesses.left_out], misfiled: misfiled.length, businesses: businesses.read };
}

/** Every record a release may decide: tourism, what the rules leave out elsewhere, and profiled places of any kind. */
async function releaseRows(client, inputs, files) {
  const rows = await readRows(client, inputs);
  const others = await otherGroups(client, inputs, files);
  const tourism = new Set(rows.map((row) => row.key));
  const named = profiledKeys(files.planning).filter((key) => !tourism.has(key));
  const profiled = named.length ? await readRows(client, inputs, { keys: named }) : [];
  const read = new Set(profiled.map((row) => row.key));
  return { rows, others, all: [...rows, ...others.rows.filter((row) => !read.has(row.key)), ...profiled] };
}

async function build(client) {
  const inputs = await activeInputs(client);
  const files = await decisionFiles();
  files.bounds = await provinceBounds(client, inputs, files.planning.map(({ name }) => name.slice(0, 2)));
  const { rows, others, all } = await releaseRows(client, inputs, files);
  const release = buildRelease(all, files);
  release.hours = hoursRows(await csv('hours.csv'), release.members, release.planning);
  const stale = files.reviewed.length - currentReviews(rows, files.reviewed).length;
  const problems = releaseProblems(release, all);
  if (problems.length) throw new Error(`Release không đạt:\n${problems.slice(0, 20).join('\n')}`);
  const hash = contentHash(release);
  // Named by snapshot and content, so the same inputs always give the same release.
  const id = `cur-${inputs.snapshot.id.slice(0, 8)}-${hash.slice(0, 12)}`;
  const manifest = {
    kind: 'poi-curation-v1', release: id, snapshot: inputs.snapshot, media_batch: inputs.batch,
    tourism_records: rows.length, misfiled_worship: others.misfiled, business_records: others.businesses, inputs: await inputHashes(), counts: releaseCounts(release),
    ...(release.approval ? { approval: release.approval } : {}), moved: movedPlaces(release), stale_reviews: stale, content_sha256: hash,
  };
  await writeAll(resolve(WORK, id), {
    'manifest.json': `${JSON.stringify(manifest, null, 1)}\n`,
    ...Object.fromEntries(PARTS.map((part) => [`${part}.ndjson`, release[part].map((item) => `${JSON.stringify(item)}\n`).join('')])),
  });
  await writeFile(resolve(WORK, 'latest'), `${id}\n`);
  // The list of corrected pins is long and is in the file.
  console.log(JSON.stringify({ ...manifest, moved: manifest.moved.length }, null, 1));
}

async function report(client) {
  const { folder, release, manifest } = await builtRelease();
  await assertSnapshot(client, manifest);
  const rows = await readRows(client, await activeInputs(client));
  const pairs = await csv('pairs.csv');
  const result = mapReport(rows, release, buildQueues(rows), pairs);
  for (const [title, group] of [['Lưới', result.grids], ['Khung', result.frames]])
    console.table(Object.entries(group).flatMap(([label, { before, after }]) => [
      { [title]: label, step: 'trước', ...before }, { [title]: label, step: 'sau', ...after }]));
  const landmarks = landmarkReport(rows, result.index, await csv('landmarks.csv'));
  console.table(landmarks);
  // A pin that moves this far is either a repaired record or a typing mistake.
  console.log('Ghim của hồ sơ địa điểm bị dời hơn 2 km');
  console.table(farMoves(release, rows, 2000));
  const displaced = [...result.displaced].map(([key, labels]) => {
    const row = result.index.byKey.get(key);
    const decision = result.index.decisions.get(key);
    return { wolfari_key: key, name_vi: row.name_vi, category: row.category, province: row.province,
      explore_status: decision?.explore_status ?? '', reason: decision?.reasons[0] ?? '', lists: [...labels].join('|') };
  });
  await writeAll(folder, {
    'report.json': `${JSON.stringify({ grids: result.grids, frames: result.frames, landmarks }, (name, value) => (name === 'lists' && value.before ? undefined : value), 1)}\n`,
    'displaced.csv': serializeCsv(['wolfari_key', 'name_vi', 'category', 'province', 'explore_status', 'reason', 'lists'], displaced),
  });
  console.log(`${displaced.length} mã rời khỏi ít nhất một nhóm 10 đầu; danh sách và số đo ở ${folder}`);
}

async function readSample(client) {
  const { release, manifest } = await builtRelease();
  await assertSnapshot(client, manifest);
  const count = Number(args.count);
  if (!Number.isInteger(count) || count < 1) throw new Error('--count phải là số nguyên dương.');
  const chosen = sample(release.curation.filter((item) => item.explore_status === args.status), count, args.seed);
  if (!chosen.length) throw new Error(`Không có mã nào ở trạng thái ${args.status}.`);
  const rows = new Map((await readRows(client, await activeInputs(client), { keys: chosen.map((item) => item.wolfari_key) })).map((row) => [row.key, row]));
  for (const item of chosen) {
    const row = rows.get(item.wolfari_key);
    console.log([item.wolfari_key, row.name_vi, row.category, item.reasons.join('+'), item.evidence.matched ?? '', row.address ?? ''].join('\t'));
  }
}

async function printCoverage(client) {
  const rows = await readRows(client, await activeInputs(client));
  const { release, manifest } = await builtRelease();
  await assertSnapshot(client, manifest);
  const { decisions } = indexRelease(release, rows);
  const all = coverage(rows);
  const eligible = coverage(rows.filter((row) => decisions.get(row.key)?.explore_status === 'ELIGIBLE'));
  console.log('Toàn nhóm du lịch');
  console.table({ ...all.provinces, all: all.total });
  console.log('Mã ELIGIBLE');
  console.table({ ...eligible.provinces, all: eligible.total });
  console.log('Hồ sơ địa điểm');
  console.table(profileCoverage(release));
}

async function verify(client) {
  const { manifest, release } = await builtRelease();
  await assertSnapshot(client, manifest);
  const inputs = await activeInputs(client);
  const { all: rows } = await releaseRows(client, inputs, await decisionFiles());
  const problems = [...await storedProblems(client, manifest), ...releaseProblems(release, rows)];
  const now = await inputHashes();
  for (const name of new Set([...Object.keys(now), ...Object.keys(manifest.inputs)])) if (now[name] !== manifest.inputs[name]) problems.push(`${name} đã đổi sau khi dựng; chạy lại build`);
  if (problems.length) throw new Error(`verify không đạt:\n${problems.slice(0, 20).join('\n')}`);
  console.log(`verify đạt: ${manifest.release}, ${release.curation.length} quyết định, ${release.entities.length} thực thể, ${release.members.length} thành viên, ${release.planning.length} hồ sơ địa điểm.`);
  return manifest;
}

const command = 'corepack pnpm poi:curation';
const steps = {
  candidates, build, report, sample: readSample, coverage: printCoverage, verify,
  async load(client) {
    const { manifest, release } = await builtRelease();
    const { loaded } = await loadRelease(client, manifest, release);
    console.log(loaded ? `Đã nạp ${manifest.release}, chưa kích hoạt. Tiếp theo: ${command} verify` : `${manifest.release} đã có sẵn, không đổi gì.`);
  },
  async activate(client) {
    const manifest = await verify(client);
    const previous = await switchRelease(client, manifest.snapshot.id, manifest.release);
    // Repeating the step must not suggest a rollback that switches curation off.
    console.log(previous === manifest.release ? `${manifest.release} đã được bật từ trước, không đổi gì.`
      : `Đang dùng ${manifest.release}. Quay lại: ${command} rollback --to ${previous ?? 'none'}`);
  },
  async rollback(client) {
    const { snapshot } = await activeInputs(client);
    const previous = await switchRelease(client, snapshot.id, args.to === 'none' ? null : args.to);
    console.log(`Đã chuyển từ ${previous ?? '(không có)'} sang ${args.to === 'none' ? 'không tuyển chọn' : args.to}.`);
  },
};

const step = steps[positionals[0]];
let client;
try {
  if (!step || positionals.length > 1) throw new Error(`Chọn một bước: ${Object.keys(steps).join(', ')}.`);
  client = await connectTravel(await travelUrl(args.env), { statementTimeout: '120s' });
  await step(client);
} catch (error) {
  // Our own messages are plain Vietnamese; driver errors may carry connection details.
  console.error(error.constructor === Error && !error.code ? error.message : safeError(error));
  process.exitCode = 1;
} finally {
  await client?.end();
}
