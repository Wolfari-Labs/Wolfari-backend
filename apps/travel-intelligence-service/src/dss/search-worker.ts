import { parentPort } from 'node:worker_threads';
import { DSS_POLICY, solveRouteDay, type EngineDay } from '@wolfari/dss-core';

export interface SearchJob {
  days: EngineDay[];
  deadlineMs: number;
  flag: SharedArrayBuffer;
}
export function solveDays(job: SearchJob) {
  const deadlineMs = Math.min(job.deadlineMs, Date.now() + DSS_POLICY.searchMs);
  const flag = new Int32Array(job.flag);
  let remaining: number = DSS_POLICY.evaluations;
  return job.days.map((day) => {
    const answer = solveRouteDay(day, {
      deadlineMs,
      maxEvaluations: remaining,
      cancelled: () => Atomics.load(flag, 0) !== 0,
    });
    remaining = Math.max(0, remaining - answer.evaluations);
    return answer;
  });
}
parentPort?.on('message', (job: SearchJob) => {
  try {
    parentPort!.postMessage({ results: solveDays(job) });
  } catch {
    parentPort!.postMessage({ error: 'DSS_SEARCH_FAILED' });
  }
});
