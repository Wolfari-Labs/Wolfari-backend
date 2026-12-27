import type { DayResult, Field, Hours, PlanningProfile, PlanQuality, VisitIdentity } from './index';

export interface TimeRange {
  startMs: number;
  endMs: number;
}
export interface EngineLeg {
  durationMs: number | null;
  distanceM?: number | null;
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
  /** Reviewed travel knowledge. Defaults of the category apply without it. */
  profile?: PlanningProfile | null;
  /** Confirmed by the team, so missing verification is not worth a note. */
  approved?: boolean;
  /** A saved activity that is itself a meal, wherever it takes place. */
  isMeal?: boolean;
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
  /** Default true. ORDER_ONLY never reserves time for a meal. */
  mealBreaks?: boolean;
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
  /** The day would gain a conflict that the saved plan does not have. */
  newConflict: boolean;
  /** The proposed day, measured like any other timed day. */
  quality: PlanQuality;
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
