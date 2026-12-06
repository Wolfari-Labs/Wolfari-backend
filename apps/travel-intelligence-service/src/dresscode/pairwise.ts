import { BASE_MODEL, type ScoringModel } from './ranking';

export interface PairwiseComparison {
  id: string;
  participant_hash: string;
  trip_hash: string;
  created_at: string;
  category: string;
  weather_tag: string;
  environment: string;
  a: { d: number; w: number };
  b: { d: number; w: number };
  chosen: 'A' | 'B';
}
const DAY_MS = 86_400_000;
const TAU = 4;
const REGULARIZATION = 0.01;
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

function featureValid(f: PairwiseComparison['a']) {
  return (
    f &&
    Number.isFinite(f.d) &&
    Number.isFinite(f.w) &&
    f.d >= 0 &&
    f.d <= 1 &&
    f.w >= 0 &&
    f.w <= 1
  );
}
function valid(c: PairwiseComparison) {
  return (
    typeof c.id === 'string' &&
    !!c.id &&
    typeof c.participant_hash === 'string' &&
    /^[a-f0-9]{64}$/.test(c.participant_hash) &&
    typeof c.trip_hash === 'string' &&
    /^[a-f0-9]{64}$/.test(c.trip_hash) &&
    Number.isFinite(Date.parse(c.created_at)) &&
    ['A', 'B'].includes(c.chosen) &&
    featureValid(c.a) &&
    featureValid(c.b) &&
    !!c.category &&
    !!c.weather_tag &&
    !!c.environment
  );
}
export function pairwiseLoss(rows: PairwiseComparison[], betaD: number) {
  if (!rows.length) throw new Error('EMPTY_VALIDATION_SET');
  return (
    rows.reduce((sum, c) => {
      const delta = betaD * (c.a.d - c.b.d) + (1 - betaD) * (c.a.w - c.b.w);
      const p = Math.min(1 - 1e-12, Math.max(1e-12, sigmoid(TAU * delta)));
      return sum - Math.log(c.chosen === 'A' ? p : 1 - p);
    }, 0) / rows.length
  );
}
function independentSplit(rows: PairwiseComparison[]) {
  // Union-find groups all connected participants AND trips. Neither can leak across the split.
  const parents = new Map<string, string>();
  const find = (key: string): string => {
    const next = parents.get(key);
    if (!next) {
      parents.set(key, key);
      return key;
    }
    if (next === key) return key;
    const root = find(next);
    parents.set(key, root);
    return root;
  };
  for (const row of rows) {
    const participant = find(`u:${row.participant_hash}`);
    const trip = find(`t:${row.trip_hash}`);
    if (participant !== trip) parents.set(trip, participant);
  }
  const groups = new Map<string, PairwiseComparison[]>();
  for (const row of rows) {
    const key = find(`u:${row.participant_hash}`);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const stable = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  const heldOutCount = Math.max(1, Math.floor(stable.length / 5));
  return {
    group_count: stable.length,
    validation: stable.slice(0, heldOutCount).flatMap(([, group]) => group),
    train: stable.slice(heldOutCount).flatMap(([, group]) => group),
  };
}
function correlation(rows: PairwiseComparison[]) {
  const d = rows.map((r) => r.a.d - r.b.d);
  const w = rows.map((r) => r.a.w - r.b.w);
  const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
  const md = mean(d),
    mw = mean(w);
  const dd = d.reduce((s, v) => s + (v - md) ** 2, 0);
  const ww = w.reduce((s, v) => s + (v - mw) ** 2, 0);
  if (dd < 1e-9 || ww < 1e-9) return 1;
  return d.reduce((s, v, i) => s + (v - md) * (w[i]! - mw), 0) / Math.sqrt(dd * ww);
}

/**
 * Offline candidate review only. Calling this never activates or approves a model.
 * Comparisons are explicit suitability feedback; trip poll votes are deliberately a separate type.
 */
export function reviewPairwiseModel(
  input: PairwiseComparison[],
  {
    now = new Date(),
    last_reviewed_at,
    incumbent = BASE_MODEL,
  }: { now?: Date; last_reviewed_at?: Date; incumbent?: ScoringModel } = {},
) {
  const windowStart = now.getTime() - 30 * DAY_MS;
  const deduped = new Map(
    input
      .filter(valid)
      .filter((c) => {
        const at = Date.parse(c.created_at);
        return at >= windowStart && at <= now.getTime();
      })
      .map((c) => [c.id, c]),
  );
  const rows = [...deduped.values()].sort((a, b) => a.id.localeCompare(b.id));
  const metadata = {
    training_window: { start: new Date(windowStart).toISOString(), end: now.toISOString() },
    n_comparisons: rows.length,
    method: 'BRADLEY_TERRY_FEATURES',
    tau: TAU,
    regularization: REGULARIZATION,
    split_policy: 'CONNECTED_PARTICIPANT_AND_TRIP_GROUPS',
    is_active: false,
    approved_at: null,
  };
  const skipped = (reason: string) => ({ ...metadata, status: 'SKIPPED' as const, reason });
  if (last_reviewed_at && now.getTime() - last_reviewed_at.getTime() < 30 * DAY_MS)
    return skipped('REVIEW_INTERVAL_30_DAYS');
  if (rows.length < 200) return skipped('NEED_200_VALID_COMPARISONS');
  if (
    new Set(rows.map((r) => r.category)).size < 3 ||
    new Set(rows.map((r) => r.weather_tag)).size < 2 ||
    new Set(rows.map((r) => r.environment)).size < 2
  )
    return skipped('INSUFFICIENT_CONTEXT_DIVERSITY');
  const split = independentSplit(rows);
  if (split.group_count < 5 || split.train.length < 100 || split.validation.length < 20)
    return skipped('INSUFFICIENT_INDEPENDENT_GROUPS');
  if (Math.abs(correlation(split.train)) >= 0.95) return skipped('CORRELATED_FEATURES');
  let betaD = BASE_MODEL.beta_d;
  for (let iteration = 0; iteration < 1500; iteration++) {
    let derivative = 0;
    for (const c of split.train) {
      const dd = c.a.d - c.b.d,
        dw = c.a.w - c.b.w;
      const p = sigmoid(TAU * (betaD * dd + (1 - betaD) * dw));
      derivative += TAU * (p - (c.chosen === 'A' ? 1 : 0)) * (dd - dw);
    }
    derivative = derivative / split.train.length + 2 * REGULARIZATION * (betaD - BASE_MODEL.beta_d);
    // Project onto the nonnegative simplex; D stays positive so missing-weather renormalization exists.
    const next = Math.min(0.9999, Math.max(0.0001, betaD - 0.05 * derivative));
    if (Math.abs(next - betaD) < 1e-10) break;
    betaD = next;
  }
  const loss = pairwiseLoss(split.validation, betaD);
  const ahpLoss = pairwiseLoss(split.validation, BASE_MODEL.beta_d);
  const incumbentLoss = pairwiseLoss(split.validation, incumbent.beta_d);
  const beatsBaseline = loss + 1e-6 < Math.min(ahpLoss, incumbentLoss);
  return {
    ...metadata,
    status: beatsBaseline ? ('PENDING_APPROVAL' as const) : ('REJECTED' as const),
    reason: beatsBaseline
      ? 'INDEPENDENT_VALIDATION_IMPROVED_REQUIRES_APPROVAL'
      : 'NO_VALIDATION_IMPROVEMENT',
    beta_d: betaD,
    beta_w: 1 - betaD,
    loss_validation: loss,
    loss_ahp_validation: ahpLoss,
    loss_incumbent_validation: incumbentLoss,
    train_count: split.train.length,
    validation_count: split.validation.length,
    independent_group_count: split.group_count,
  };
}
