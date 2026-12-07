import { baseSequence, compare, evaluate, prepareDay, renderDay } from './evaluate-day';
import type { Evaluation, Prepared, Sequence } from './evaluate-day';
import type { EngineDay, SearchBudget, SearchResult } from './engine-types';
import { DSS_POLICY } from './index';

function compatible(input: Prepared, order: readonly number[]) {
  // Do not carry a visit across a preserved untimed boundary.
  let smallestAllowed = -1,
    largestSeen = -1;
  for (const i of order) {
    if (i < smallestAllowed) return false;
    const { v } = input.visits[i];
    if (!v.requested && !v.interval) {
      if (largestSeen > i) return false;
      smallestAllowed = i;
    }
    largestSeen = Math.max(i, largestSeen);
  }
  return true;
}

function insertAt(seq: Sequence, id: number, gap: number): Sequence {
  const order = seq.order.filter((i) => i !== id);
  order.splice(gap, 0, id);
  return { order, active: new Set([...seq.active, id]) };
}

export function solveRouteDay(day: EngineDay, budget: SearchBudget = {}): SearchResult {
  const deadline = Math.min(Date.now() + DSS_POLICY.searchMs, budget.deadlineMs ?? Infinity);
  const limit = Math.min(DSS_POLICY.evaluations, budget.maxEvaluations ?? DSS_POLICY.evaluations);
  const input = prepareDay(day),
    base = baseSequence(input);
  const candidates = input.visits.filter((v) => v.eligible).map((v) => v.i);
  const reasons = new Map<number, string>();
  const current = evaluate(input, base);
  let best = current,
    evaluations = 0,
    stopReason = 'SEARCH_COMPLETED';
  function cutoff() {
    if (budget.cancelled?.()) stopReason = 'CANCELLED';
    else if (Date.now() >= deadline) stopReason = 'DEADLINE_EXCEEDED';
    else if (evaluations >= limit) stopReason = 'EVALUATION_LIMIT';
    return stopReason !== 'SEARCH_COMPLETED';
  }
  function attempt(seq: Sequence, id?: number) {
    if (cutoff()) return undefined;
    evaluations++;
    if (!compatible(input, seq.order)) {
      if (id !== undefined && !reasons.has(id)) reasons.set(id, 'UNTIMED_CONTEXT_BARRIER');
      return undefined;
    }
    const e = evaluate(input, seq);
    if (e.hard.length) {
      if (id !== undefined) {
        const failure = e.hard.find((f) => f.indices.includes(id)) ?? e.hard[0];
        reasons.set(id, failure.reason);
      }
      return undefined;
    }
    if (compare(e, best) < 0) best = e;
    return e;
  }

  // Replay the entire current order first, including every retained reservation.
  const all = new Set(candidates);
  const replay: Sequence = {
    order: input.visits.filter((o) => all.has(o.i) || base.order.includes(o.i)).map((o) => o.i),
    active: all,
  };
  attempt(replay);

  // Nearest feasible baseline. Append to the current prefix in each fixed gap,
  // allowing appointments between runs of flexible visits. Failed insertions do
  // not end the candidate scan.
  let nearest = current;
  while (!cutoff()) {
    let choice: Evaluation | undefined;
    let incoming = Infinity,
      chosenSlack = Infinity,
      chosenId = '';
    for (const id of candidates) {
      if (nearest.seq.active.has(id)) continue;
      const rest = nearest.seq.order.filter((i) => i !== id);
      for (let g = 0; g <= rest.length && !cutoff(); g++) {
        if (g < rest.length && nearest.seq.active.has(rest[g])) continue;
        const e = attempt(insertAt(nearest.seq, id, g), id);
        if (!e) continue;
        const predecessor = g === 0 ? day.startAnchor : day.visits[rest[g - 1]].node;
        const node = day.visits[id].node!;
        const leg = predecessor == null ? 0 : day.matrix[predecessor]?.[node]?.durationMs;
        const cost = leg ?? Infinity,
          slack = e.timed.get(id)!.slack,
          key = input.ids[id];
        if (
          !choice ||
          cost < incoming ||
          (cost === incoming &&
            (slack < chosenSlack ||
              (slack === chosenSlack &&
                (key < chosenId || (key === chosenId && compare(e, choice) < 0)))))
        ) {
          choice = e;
          incoming = cost;
          chosenSlack = slack;
          chosenId = key;
        }
      }
      if (cutoff()) break;
    }
    if (!choice) break;
    nearest = choice;
  }

  // Regret-2 uses insertion cost to choose the next visit; completed incumbents
  // always use the lexicographic product objective.
  let regret = current;
  while (!cutoff()) {
    let choice: Evaluation | undefined,
      bestRegret = -Infinity,
      chosenSlack = Infinity,
      chosenId = '';
    for (const id of candidates) {
      if (regret.seq.active.has(id)) continue;
      const remaining = regret.seq.order.length - (regret.seq.order.includes(id) ? 1 : 0);
      let first: Evaluation | undefined, second: Evaluation | undefined;
      for (let g = 0; g <= remaining && !cutoff(); g++) {
        const e = attempt(insertAt(regret.seq, id, g), id);
        if (!e) continue;
        if (!first || compare(e, first) < 0) {
          second = first;
          first = e;
        } else if (!second || compare(e, second) < 0) second = e;
      }
      if (first) {
        const delta = second ? second.travel - first.travel : Infinity;
        const slack = first.timed.get(id)!.slack,
          key = input.ids[id];
        if (
          !choice ||
          delta > bestRegret ||
          (delta === bestRegret &&
            (slack < chosenSlack || (slack === chosenSlack && key < chosenId)))
        ) {
          bestRegret = delta;
          choice = first;
          chosenSlack = slack;
          chosenId = key;
        }
      }
      if (cutoff()) break;
    }
    if (!choice) break;
    regret = choice;
  }

  while (!cutoff()) {
    const seed = best;
    for (let i = 0; i < seed.seq.order.length && !cutoff(); i++) {
      const id = seed.seq.order[i];
      if (!seed.seq.active.has(id)) continue;
      for (let j = 0; j < seed.seq.order.length && !cutoff(); j++) {
        if (i === j) continue;
        attempt(insertAt(seed.seq, id, j));
        if (j <= i || !seed.seq.active.has(seed.seq.order[j])) continue;
        const order = [...seed.seq.order];
        [order[i], order[j]] = [order[j], order[i]];
        attempt({ order, active: seed.seq.active });
      }
    }
    if (best === seed) break;
  }
  return {
    result: renderDay(input, best, reasons, stopReason !== 'SEARCH_COMPLETED'),
    stopReason,
    travelMs: best.travel,
    waitingMs: best.waiting,
    evaluations,
  };
}
