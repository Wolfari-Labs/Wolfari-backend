import { Injectable } from '@nestjs/common';
import { DatabaseProvider } from '@wolfari/database';
import { fail } from '../trip-common';
import { PlanService } from './plan.service';
import {
  findConflicts,
  transferKey,
  transfersToCheck,
  type PlanConflictView,
  type Transfer,
} from './plan-conflicts';
import { TravelClient } from './travel.client';

/** Drive-time lookups run a few at a time so one Plan cannot flood Travel. */
const CONCURRENCY = 4;

export interface PlanConflictsView {
  plan_version: number;
  conflicts: PlanConflictView[];
  travel_checked: boolean;
}

@Injectable()
export class PlanConflictService {
  constructor(
    private readonly plans: PlanService,
    private readonly database: DatabaseProvider,
    private readonly travel: TravelClient,
  ) {}

  async conflicts(
    actor: unknown,
    trip: unknown,
    correlationId: string,
  ): Promise<PlanConflictsView> {
    // getPlan checks that the actor is a current member before anything is read.
    const plan = await this.plans.getPlan(actor, trip);
    const zone = await this.database.query<{ timezone: string }>(
      'SELECT timezone FROM trips WHERE id=$1 AND deleted_at IS NULL',
      [plan.trip_id],
    );
    const timeZone = zone.rows[0]?.timezone ?? fail('RESOURCE_NOT_FOUND', 404);
    const transfers = transfersToCheck(plan.activities, plan.selected_locations, timeZone);
    const { times, complete } = await this.driveTimes(transfers, correlationId);
    return {
      plan_version: plan.plan_version,
      conflicts: findConflicts(plan.activities, plan.selected_locations, timeZone, times),
      travel_checked: complete,
    };
  }

  /** Drive time per transfer; `complete` is false when Travel is off or a lookup failed. */
  private async driveTimes(transfers: Transfer[], correlationId: string) {
    const times = new Map<string, number>();
    if (!transfers.length) return { times, complete: true };
    if (!this.travel.configured) return { times, complete: false };
    let complete = true;
    const queue = [...transfers];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const seconds = await this.travel.driveSeconds(
            next.fromPoint,
            next.toPoint,
            correlationId,
          );
          // No road route: nothing to compare, but the transfer was checked.
          if (seconds !== null) times.set(transferKey(next.from, next.to), seconds);
        } catch {
          complete = false;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, transfers.length) }, worker));
    return { times, complete };
  }
}
