import type { DayResult, Field, Hours, VisitIdentity } from './index';

export interface TimeRange {
  startMs: number;
  endMs: number;
}
export interface EngineLeg {
  durationMs: number | null;
  reason?: string;
  stale?: boolean;
  isMock?: boolean;
  evidenceId?: string;
}
export interface EngineVisit {
  identity: VisitIdentity;
  requested: boolean;
  movable: boolean;
  node: number | null;
  interval?: TimeRange;
  taxonomy: string;
  name?: string | null;
  overrideMinutes?: number | null;
  savedMinutes?: number | null;
  poiMinutes?: number | null;
  hours?: Field<Hours> | null;
  /** One deadline per normalized access window, in chronological order. */
  lastAdmissionMs?: readonly number[];
  unavailableReason?: string;
  conditionalReasons?: readonly string[];
}
export interface EngineDay {
  date: string;
  windows: readonly TimeRange[];
  visits: readonly EngineVisit[];
  matrix: readonly (readonly EngineLeg[])[];
  startAnchor?: number;
  endAnchor?: number;
  applyMode: 'ORDER_ONLY' | 'ORDER_AND_TIME';
}
export interface SearchBudget {
  maxEvaluations?: number;
  deadlineMs?: number;
  cancelled?: () => boolean;
}
export interface SearchResult {
  result: DayResult;
  stopReason: string;
  evaluations: number;
  travelMs: number;
  waitingMs: number;
}
export function occurrenceId(visit: EngineVisit): string {
  return visit.identity.activity_id ?? visit.identity.candidate_visit_id;
}
export function validInterval(range: TimeRange): boolean {
  return (
    Number.isSafeInteger(range.startMs) &&
    Number.isSafeInteger(range.endMs) &&
    range.endMs > range.startMs &&
    Math.abs(range.startMs) <= 8640000000000000 &&
    Math.abs(range.endMs) <= 8640000000000000
  );
}
