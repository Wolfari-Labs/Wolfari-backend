import { isVnProvinceCode } from '@wolfari/common';
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseProvider } from '@wolfari/database';
import {
  DSS_POLICY,
  DSS_ROUTE_POLICY,
  HOURS_ESTIMATE_VERSION,
  estimateHours,
  totalQuality,
  validationLegs,
  type AssignDaysRequest,
  type AssignDaysResult,
  type DecisionEvidence,
  type EngineDay,
  type EngineLeg,
  type PlanningFacts,
  type RouteOrderRequest,
  type TravelMode,
} from '@wolfari/dss-core';
import { DSS_BOUNDARY_V1, loadConfiguredDssBoundary } from '../dss-catalog-boundary';
import { hasUsableHours, pinDssCatalog } from '../dss-catalog';
import { createDssRouteAdapter } from '../dss-route-config';
import type { Cell, RouteNode, TableEvidence } from '../dss-route';
import { assignInput, assignResult } from './assign-input';
import { aggregate, dayGroup, totalCounts } from './proposal';
import {
  hash,
  prepareDay,
  routeNode,
  checkLimit,
  type LocationFact,
  type Snapshot,
} from './preview-input';
import { SearchPool } from './search-pool';

function routeEvidence(raw: TableEvidence): DecisionEvidence {
  return {
    id: raw.key,
    source: 'OSRM',
    record_id: raw.key,
    revision: raw.graphRevision,
    license: 'ODbL-1.0',
    attribution: raw.attribution,
    fetched_at: new Date(raw.fetchedAt).toISOString(),
    stale: raw.stale,
    is_mock: raw.isMock,
    evidence_hash: hash([
      raw.key,
      raw.mode,
      raw.graphRevision,
      raw.profileRevision,
      raw.fetchedAt,
      raw.stale,
      raw.isMock,
      raw.sourceSnaps,
      raw.destinationSnaps,
    ]),
  };
}
function leg(cell: Cell, evidence: TableEvidence[]): EngineLeg {
  const e = cell.evidenceIndex === null ? undefined : evidence[cell.evidenceIndex];
  return {
    durationMs: cell.durationSeconds === null ? null : Math.round(cell.durationSeconds * 1000),
    distanceM: cell.distanceM,
    ...(cell.reason ? { reason: cell.reason } : {}),
    ...(e ? { evidenceId: e.key, stale: e.stale, isMock: e.isMock } : {}),
  };
}
/** Places without recorded hours get typical ones for their name and category. */
function withEstimatedHours(facts: PlanningFacts, name: string, taxonomy: string): PlanningFacts {
  if (hasUsableHours(facts)) return facts;
  const value = estimateHours(name, taxonomy);
  if (!value) return facts;
  return {
    ...facts,
    hours: {
      value,
      origin: 'PROVIDER',
      status: 'SOURCE_SUPPORTED',
      stale: null,
      evidence: {
        source: 'wolfari-estimate',
        record_id: taxonomy || 'name',
        revision: HOURS_ESTIMATE_VERSION,
        license: null,
        attribution: null,
        fetched_at: null,
      },
    },
  };
}
@Injectable()
export class DssService implements OnApplicationShutdown {
  private readonly pool = new SearchPool();
  constructor(
    private readonly db: DatabaseProvider,
    private readonly config: ConfigService,
  ) {}
  private async locations(snapshot: Snapshot) {
    const boundary = await loadConfiguredDssBoundary(
      this.config.get<string>('DSS_BOUNDARY_DIR'),
    ).catch(() => null);
    const pinned = await pinDssCatalog(
      this.db,
      boundary ?? {
        revision: DSS_BOUNDARY_V1.revision,
        has: isVnProvinceCode,
        byPoint: () => null,
      },
    );
    const rows = await pinned.resolve(
      snapshot.selected_locations.map((s) => ({ occurrenceId: s.id, facts: s.planning_facts })),
    );
    const byId = new Map<string, LocationFact>();
    const source = new Map(snapshot.selected_locations.map((s) => [s.id, s]));
    for (const row of rows) {
      const saved = source.get(row.occurrenceId)!;
      const taxonomy = row.taxonomy ?? saved.taxonomy ?? saved.category ?? '';
      byId.set(row.occurrenceId, {
        facts: withEstimatedHours(row.facts, saved.name, taxonomy),
        region: row.resolvedRegion?.code ?? null,
        taxonomy,
        name: saved.name,
        profile: row.profile ?? null,
        approved: row.approved === true,
      });
    }
    return { byId, catalog: pinned.snapshotId ?? 'SAVED_SNAPSHOT' };
  }
  /** Travel matrix of one set of places, with the evidence behind it. */
  private router(mode: TravelMode, deadlineMs: number, signal: AbortSignal) {
    const route = createDssRouteAdapter(this.config, this.db, DSS_ROUTE_POLICY);
    const request = {
      mode,
      deadlineMs: Math.min(deadlineMs, Date.now() + DSS_ROUTE_POLICY.routeBudgetMs),
      signal,
    };
    return async (nodes: RouteNode[]) => {
      const { cells, evidence } = await route.matrix(nodes, request);
      return { evidence, legs: cells.map((row) => row.map((cell) => leg(cell, evidence))) };
    };
  }
  /** Gives every loose place a day. The answer is a request that `preview` then runs as usual. */
  async assignDays(
    snapshot: Snapshot,
    request: AssignDaysRequest,
    deadlineMs: number,
    signal: AbortSignal,
  ): Promise<AssignDaysResult> {
    if (signal.aborted) throw Error('CANCELLED');
    checkLimit(snapshot.activities.length + request.pool.length, DSS_POLICY.inspectedOccurrences);
    checkLimit(request.pool.length + request.fixed_day.length, DSS_POLICY.requestedPerRequest);
    const { byId } = await this.locations(snapshot);
    const { nodes, input } = assignInput(snapshot, request, byId);
    checkLimit(nodes.length, DSS_POLICY.nodesPerDay);
    const { legs } = await this.router(request.travel_mode, deadlineMs, signal)(nodes);
    const output = await this.pool.run(signal, () =>
      this.pool.assign({ ...input, matrix: legs }, deadlineMs, signal),
    );
    return assignResult(snapshot, request, input, output);
  }
  async preview(
    snapshot: Snapshot,
    request: RouteOrderRequest,
    deadlineMs: number,
    signal: AbortSignal,
  ) {
    if (signal.aborted) throw Error('CANCELLED');
    checkLimit(
      snapshot.activities.length + snapshot.candidates.length,
      DSS_POLICY.inspectedOccurrences,
    );
    checkLimit(
      request.days.reduce((sum, d) => sum + d.requested.length, 0),
      DSS_POLICY.requestedPerRequest,
    );
    for (const d of request.days) checkLimit(d.requested.length, DSS_POLICY.requestedPerDay);
    const { byId, catalog } = await this.locations(snapshot);
    const prepared = request.days.map((scope) => prepareDay(snapshot, request, scope, byId));
    checkLimit(
      prepared.reduce((n, day) => n + day.nodes.length, 0),
      DSS_POLICY.nodesPerRequest,
    );
    const matrix = this.router(request.travel_mode, deadlineMs, signal);
    const evidence = new Map<string, DecisionEvidence>();
    for (const { facts } of byId.values())
      for (const field of [facts.coordinates, facts.hours, facts.region, facts.duration_minutes]) {
        if (!field.evidence) continue;
        const id = hash(field.evidence);
        evidence.set(id, {
          ...field.evidence,
          id,
          stale: field.stale,
          is_mock: field.evidence.source === 'TEST_FIXTURE',
        });
      }
    const days: EngineDay[] = [];
    let graph: string | null = null,
      profile: string | null = null;
    for (const item of prepared) {
      const { evidence: tables, legs } = await matrix(item.nodes);
      for (const e of tables) {
        evidence.set(e.key, routeEvidence(e));
        graph = e.graphRevision;
        profile = e.profileRevision;
      }
      days.push({ ...item.day, matrix: legs });
    }
    const responses = await this.pool.run(signal, () => this.pool.search(days, deadlineMs, signal));
    const results = responses.map((r) => r.result);
    const groups = responses.flatMap(
      (r) => dayGroup(snapshot, request, r.result, r.newConflict) ?? [],
    );
    return {
      day_results: results,
      counts: totalCounts(results),
      apply_groups: groups,
      applicable: groups.length > 0,
      proposal_assessment: aggregate(results, 'proposal_assessment'),
      resulting_plan_assessment: aggregate(results, 'resulting_plan_assessment'),
      versions: {
        algorithm: 'route-order-v2',
        policy: DSS_POLICY.version,
        config: hash(DSS_POLICY),
        catalog,
        enrichment: 'dss-facts-v1',
        graph,
        profile,
      },
      decision_evidence_hash: hash([days, [...evidence.values()]]),
      quality: totalQuality(responses.map((r) => r.quality)),
      search_stop_reason: [...new Set(responses.map((r) => r.stopReason))].join('+'),
      evaluations: responses.reduce((sum, r) => sum + r.evaluations, 0),
      provider_evidence: [...evidence.values()],
    };
  }
  async validate(
    snapshot: Snapshot,
    request: { travel_mode?: TravelMode },
    deadlineMs: number,
    signal: AbortSignal,
  ) {
    checkLimit(snapshot.activities.length, DSS_POLICY.validationActivities);
    if (!request.travel_mode)
      return { legs: [], provider_evidence: [], unchecked_reason: 'TRAVEL_MODE_NOT_PROVIDED' };
    const byId = new Map(snapshot.selected_locations.map((s) => [s.id, s.planning_facts]));
    const nodes = snapshot.activities.map((a) => {
      const facts = byId.get(a.selected_location_id ?? '');
      return routeNode(facts ? { facts, region: null, taxonomy: '' } : undefined);
    });
    const pairs = validationLegs(
      snapshot.activities.map((a) => ({
        id: a.id,
        date: a.effective_date ?? '',
        startMs: a.starts_at ? Date.parse(a.starts_at) : null,
        endMs: a.ends_at ? Date.parse(a.ends_at) : null,
      })),
    );
    const route = createDssRouteAdapter(this.config, this.db, DSS_ROUTE_POLICY);
    const data = await route.legs(
      pairs.map((p) => ({ from: nodes[p.from], to: nodes[p.to] })),
      { mode: request.travel_mode, deadlineMs, signal },
    );
    return {
      legs: data.cells.map((c) => leg(c, data.evidence)),
      provider_evidence: data.evidence.map(routeEvidence),
    };
  }
  onApplicationShutdown() {
    return this.pool.close();
  }
}
