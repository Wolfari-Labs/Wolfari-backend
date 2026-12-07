// Offline model review. Requires the Trip and Travel migrations; never runs migrations itself.
// review --operator NAME; approve --model VERSION --operator NAME [--activate]
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readEnv, root } from './config.mjs';
import { connectDatabase, safeError } from './migrations.mjs';

const require = createRequire(import.meta.url);
const MODEL = /^[a-zA-Z0-9_.-]{1,80}$/;

export function parseArguments(args) {
  const [action, ...rest] = args;
  if (!['review', 'approve'].includes(action)) throw new Error('Use review or approve.');
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--activate') {
      if (options.activate) throw new Error('Duplicate --activate.');
      options.activate = true;
      continue;
    }
    if (!['--operator', '--model'].includes(key) || !rest[i + 1] || rest[i + 1].startsWith('--'))
      throw new Error('Expected --operator NAME, --model VERSION or --activate.');
    if (options[key.slice(2)] !== undefined) throw new Error('Duplicate option.');
    options[key.slice(2)] = rest[++i];
  }
  if (typeof options.operator !== 'string' || !/^[\p{L}\p{N}@_. -]{2,100}$/u.test(options.operator))
    throw new Error('--operator NAME is required for the audit record.');
  if (action === 'review' && (options.model || options.activate))
    throw new Error('review does not approve or activate a model.');
  if (action === 'approve' && !MODEL.test(options.model ?? ''))
    throw new Error('approve requires --model VERSION.');
  return { action, ...options };
}

/**
 * A pseudonymous research-only projection. Raw trip IDs, names, notes and instructions do not
 * leave trip_db. Mixed/no-weather contexts remain stored but cannot identify D/W weights.
 */
export function feedbackComparisons(rows) {
  const included = [],
    exclusions = { no_full_weather: 0, malformed_snapshot: 0 };
  for (const row of rows) {
    const snapshot = row.context_snapshot;
    const a = snapshot?.color_a?.features,
      b = snapshot?.color_b?.features;
    if (
      a?.weather_coverage !== 1 ||
      b?.weather_coverage !== 1 ||
      typeof a.w !== 'number' ||
      typeof b.w !== 'number'
    ) {
      exclusions.no_full_weather++;
      continue;
    }
    const activities = snapshot.activities;
    const breakdown = snapshot.per_activity_breakdown;
    if (
      !Array.isArray(activities) ||
      !activities.length ||
      !Array.isArray(breakdown) ||
      !/^[a-f0-9]{64}$/.test(snapshot.trip_group ?? '') ||
      ![row.color_a, row.color_b].includes(row.chosen_color_id)
    ) {
      exclusions.malformed_snapshot++;
      continue;
    }
    const categories = [
      ...new Set(breakdown.map((item) => String(item.category ?? 'other'))),
    ].sort();
    const tags = [
      ...new Set(breakdown.map((item) => item.weather_provenance?.tag).filter(Boolean)),
    ].sort();
    const environments = [
      ...new Set(breakdown.map((item) => String(item.environment ?? 'UNKNOWN'))),
    ].sort();
    // Scope gives meaningful contextual diversity even when valid weather contexts are all outdoor.
    const environment = `${environments.join('+')}:${snapshot.scope_type ?? 'UNKNOWN'}`;
    included.push({
      id: row.id,
      participant_hash: row.participant_hash,
      trip_hash: snapshot.trip_group,
      created_at: new Date(row.created_at).toISOString(),
      category: categories.join('+'),
      weather_tag: tags.join('+') || 'UNKNOWN',
      environment,
      a: { d: a.d, w: a.w },
      b: { d: b.d, w: b.w },
      chosen: row.chosen_color_id === row.color_a ? 'A' : 'B',
    });
  }
  return { included, exclusions };
}

async function database(service) {
  const explicit = process.env[`DRESSCODE_${service.toUpperCase()}_DATABASE_URL`];
  const directory = service === 'trip' ? 'trip-workspace-service' : 'travel-intelligence-service';
  const env = explicit ? null : await readEnv(resolve(root, 'apps', directory, '.env'));
  return connectDatabase(service, explicit ?? env.DATABASE_URL);
}

export async function reviewModels({
  travel,
  trip,
  operator,
  now = new Date(),
  reviewPairwiseModel,
}) {
  await travel.query('BEGIN');
  try {
    await travel.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('dresscode-model-review',0))",
    );
    const incumbent = (
      await travel.query(
        `SELECT model_version,beta_d::float8,beta_w::float8,method
       FROM dresscode_scoring_models WHERE is_active AND status='approved' FOR UPDATE`,
      )
    ).rows[0];
    if (!incumbent) throw new Error('ACTIVE_MODEL_MISSING');
    const latest = (
      await travel.query(
        `SELECT reviewed_at FROM dresscode_model_reviews
       WHERE report->>'reason' IS DISTINCT FROM 'REVIEW_INTERVAL_30_DAYS'
       ORDER BY reviewed_at DESC LIMIT 1`,
      )
    ).rows[0];
    const windowStart = new Date(now.getTime() - 30 * 86_400_000);
    // Separate read-only Trip connection, with no cross-service JOIN or transaction.
    const rows = (
      await trip.query(
        `SELECT id,participant_hash,context_snapshot,color_a,color_b,chosen_color_id,created_at
       FROM dresscode_pairwise_feedback WHERE created_at >= $1 AND created_at <= $2 ORDER BY id`,
        [windowStart, now],
      )
    ).rows;
    const { included, exclusions } = feedbackComparisons(rows);
    const evaluation = {
      ...reviewPairwiseModel(included, {
        now,
        incumbent,
        last_reviewed_at: latest ? new Date(latest.reviewed_at) : undefined,
      }),
      incumbent_model_version: incumbent.model_version,
      feedback_rows: rows.length,
      exclusions,
    };
    let modelVersion = null;
    if (evaluation.status === 'PENDING_APPROVAL') {
      modelVersion = `bt-${now.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
      await travel.query(
        `INSERT INTO dresscode_scoring_models(model_version,beta_d,beta_w,method,status,is_active,
         training_window,n_comparisons,loss_validation,evaluation)
         VALUES($1,$2,$3,'BRADLEY_TERRY_FEATURES','candidate',false,$4::jsonb,$5,$6,$7::jsonb)`,
        [
          modelVersion,
          evaluation.beta_d,
          evaluation.beta_w,
          JSON.stringify(evaluation.training_window),
          evaluation.n_comparisons,
          evaluation.loss_validation,
          JSON.stringify(evaluation),
        ],
      );
    }
    await travel.query(
      `INSERT INTO dresscode_model_reviews(reviewed_at,operator,status,model_version,report)
       VALUES($1,$2,$3,$4,$5::jsonb)`,
      [now, operator, evaluation.status, modelVersion, JSON.stringify(evaluation)],
    );
    await travel.query('COMMIT');
    return { ...evaluation, model_version: modelVersion, action: 'REVIEW_ONLY' };
  } catch (error) {
    await travel.query('ROLLBACK');
    throw error;
  }
}

export async function approveModel({ travel, model, operator, activate = false }) {
  await travel.query('BEGIN');
  try {
    await travel.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('dresscode-model-review',0))",
    );
    const current = (
      await travel.query(
        "SELECT model_version FROM dresscode_scoring_models WHERE is_active AND status='approved' FOR UPDATE",
      )
    ).rows[0];
    const candidate = (
      await travel.query(
        `SELECT model_version,status,evaluation,beta_d,beta_w,n_comparisons,loss_validation
       FROM dresscode_scoring_models WHERE model_version=$1 FOR UPDATE`,
        [model],
      )
    ).rows[0];
    if (
      !candidate ||
      !['candidate', 'approved'].includes(candidate.status) ||
      candidate.evaluation?.status !== 'PENDING_APPROVAL' ||
      candidate.evaluation?.incumbent_model_version !== current?.model_version ||
      candidate.n_comparisons < 200 ||
      candidate.evaluation?.split_policy !== 'CONNECTED_PARTICIPANT_AND_TRIP_GROUPS' ||
      !Number.isInteger(candidate.evaluation?.independent_group_count) ||
      candidate.evaluation.independent_group_count < 5 ||
      !Number.isInteger(candidate.evaluation?.validation_count) ||
      candidate.evaluation.validation_count < 20 ||
      !Number.isFinite(candidate.loss_validation) ||
      !Number.isFinite(candidate.evaluation?.loss_ahp_validation) ||
      !Number.isFinite(candidate.evaluation?.loss_incumbent_validation) ||
      candidate.loss_validation + 1e-6 >=
        Math.min(
          candidate.evaluation.loss_ahp_validation,
          candidate.evaluation.loss_incumbent_validation,
        )
    )
      throw new Error('CANDIDATE_NOT_ELIGIBLE_OR_INCUMBENT_CHANGED');
    if (activate)
      await travel.query('UPDATE dresscode_scoring_models SET is_active=false WHERE is_active');
    await travel.query(
      `UPDATE dresscode_scoring_models SET status='approved',approved_at=coalesce(approved_at,now()),
       approved_by=coalesce(approved_by,$2),is_active=$3 WHERE model_version=$1`,
      [model, operator, activate],
    );
    await travel.query(
      `INSERT INTO dresscode_model_approvals(model_version,operator,action,previous_model_version)
       VALUES($1,$2,$3,$4)`,
      [model, operator, activate ? 'ACTIVATE' : 'APPROVE', current?.model_version ?? null],
    );
    await travel.query('COMMIT');
    return { model_version: model, status: 'APPROVED', is_active: activate, operator };
  } catch (error) {
    await travel.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const {
    reviewPairwiseModel,
  } = require('../apps/travel-intelligence-service/dist/dresscode/pairwise.js');
  const travel = await database('travel');
  let trip;
  try {
    let result;
    if (options.action === 'review') {
      trip = await database('trip');
      await trip.query('BEGIN READ ONLY');
      result = await reviewModels({
        travel,
        trip,
        operator: options.operator,
        reviewPairwiseModel,
      });
      await trip.query('COMMIT');
    } else result = await approveModel({ travel, ...options });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await trip?.end();
    await travel.end();
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error('Dresscode model operation failed:', safeError(error));
    process.exitCode = 1;
  });
}
