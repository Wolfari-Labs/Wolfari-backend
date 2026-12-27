import { parentPort } from 'node:worker_threads';
import {
  assignDays,
  DSS_POLICY,
  solveRouteDay,
  type AssignInput,
  type AssignOutput,
  type EngineDay,
  type SearchResult,
} from '@wolfari/dss-core';

interface Limits {
  deadlineMs: number;
  flag: SharedArrayBuffer;
}
export type SearchJob = Limits & ({ days: EngineDay[] } | { trip: AssignInput });
export type SearchReply = { results: SearchResult[] } | { assigned: AssignOutput };

const cancelled = (flag: SharedArrayBuffer) => {
  const view = new Int32Array(flag);
  return () => Atomics.load(view, 0) !== 0;
};
export function solveDays({ days, deadlineMs, flag }: Limits & { days: EngineDay[] }) {
  let remaining: number = DSS_POLICY.evaluations;
  return days.map((day, d) => {
    const answer = solveRouteDay(day, {
      deadlineMs,
      // An overfull first day must not use up the search of the days after it.
      maxEvaluations: Math.floor(remaining / (days.length - d)),
      cancelled: cancelled(flag),
    });
    remaining -= answer.evaluations;
    return answer;
  });
}
export function assignTrip({ trip, deadlineMs, flag }: Limits & { trip: AssignInput }) {
  return assignDays(trip, { deadlineMs, cancelled: cancelled(flag) });
}
parentPort?.on('message', (job: SearchJob) => {
  try {
    const reply: SearchReply =
      'trip' in job ? { assigned: assignTrip(job) } : { results: solveDays(job) };
    parentPort!.postMessage(reply);
  } catch {
    parentPort!.postMessage({ error: 'DSS_SEARCH_FAILED' });
  }
});
