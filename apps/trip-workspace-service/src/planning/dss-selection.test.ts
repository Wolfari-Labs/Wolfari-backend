import { describe, expect, it, vi } from 'vitest';
import type { Coordinates, Field, Hours, PlanningFacts, Region } from '@wolfari/dss-core';
import type { QueryClient } from '../trip-common';
import { movedPinFacts, savedPlanningFacts } from './dss-selection';
import {
  projectLocation,
  readPlanLists,
  type ActivityRow,
  type LocationRow,
} from './plan.projection';

const field = <T>(value: T | null): Field<T> => ({
  value,
  origin: 'PROVIDER',
  status: value === null ? 'UNKNOWN' : 'SOURCE_SUPPORTED',
  evidence: {
    source: 'osm',
    record_id: 'fixture-place',
    revision: 'fixture-source-revision',
    license: 'ODbL-1.0',
    attribution: 'TEST_FIXTURE',
    fetched_at: null,
  },
  stale: null,
});
function facts(): PlanningFacts {
  return {
    version: 'dss-facts-v1',
    canonical_key: 'fixture-place',
    catalog_revision: 'fixture-catalog-revision',
    coordinates: field<Coordinates>({
      latitude: 16.06,
      longitude: 108.24,
      quality: 'PROVIDER_REPORTED',
      pileup: false,
    }),
    region: field<Region>({ code: '48', boundary_revision: 'fixture-boundary-revision' }),
    hours: field<Hours>(null),
    duration_minutes: field(45),
  };
}
function location(overrides: Partial<LocationRow> = {}): LocationRow {
  return {
    id: 'selected-location',
    trip_id: 'trip',
    name: 'Fixture place',
    address: null,
    latitude: '16.060000',
    longitude: '108.240000',
    provider: 'WOLFARI',
    provider_place_id: 'fixture-place',
    source: 'PROVIDER',
    opening_hours: null,
    fetched_at: null,
    metadata: {
      attribution: 'TEST_FIXTURE',
      categories: ['temple'],
    },
    ...overrides,
  };
}
function occurrence(id: string, startsAt: string): ActivityRow {
  return {
    id,
    trip_id: 'trip',
    title: 'Repeated fixture place',
    description: null,
    public_description: null,
    activity_type: 'SIGHTSEEING',
    selected_location_id: 'selected-location',
    starts_at: startsAt,
    ends_at: null,
    scheduled_date: null,
    position: id === 'first-occurrence' ? 0 : 1,
    status: 'TODO',
    source: 'PROVIDER',
    completed_by_user_id: null,
    completed_at: null,
    created_by_user_id: 'member',
  };
}

describe('DSS selection compatibility with the Dresscode integration', () => {
  it('stores only a real move as a user override and invalidates the former polygon', () => {
    const original = facts();
    const row = location({ planning_facts: original });
    expect(movedPinFacts(row, '16.06', '108.240000')).toBeUndefined();
    const moved = movedPinFacts(row, '21.030000', '105.850000')!;
    expect(moved.coordinates).toMatchObject({
      origin: 'USER_OVERRIDE', status: 'UNKNOWN', evidence: null,
      value: { latitude: 21.03, longitude: 105.85, quality: 'USER_REPORTED', pileup: false },
    });
    expect(moved.region.value).toBeNull();
    expect(moved.canonical_key).toBe(original.canonical_key);
    expect(moved.duration_minutes).toEqual(original.duration_minutes);
    expect(moved.hours).toEqual(original.hours);
    expect(original.region.value?.code).toBe('48');
    const cleared = movedPinFacts(row, null, null)!;
    expect(cleared.coordinates).toMatchObject({ origin: 'USER_OVERRIDE', value: null });
    const restored = movedPinFacts(location({ latitude: null, longitude: null, planning_facts: cleared }),
      '16.060000', '108.240000')!;
    expect(restored.coordinates.value?.latitude).toBe(16.06);
    expect(restored.coordinates.origin).toBe('USER_OVERRIDE');
    expect(restored.region.value).toBeNull();
  });
  it('preserves archived-source facts, duration and nullable acquisition time in Plan projection', () => {
    const saved = facts();
    const row = location({ planning_facts: saved });
    const projected = projectLocation(row, 12);

    expect(projected.planning_facts).toBe(saved);
    expect(projected.planning_facts.duration_minutes.value).toBe(45);
    expect(projected.planning_facts.region.value?.code).toBe('48');
    expect(projected.planning_facts.coordinates.evidence?.source).toBe('osm');
    expect(projected.planning_facts.coordinates.evidence?.fetched_at).toBeNull();
    expect(projected.fetched_at).toBeNull();
    expect(projected.metadata).toEqual({ attribution: 'TEST_FIXTURE' });
    expect(row.metadata.categories).toEqual(['temple']);
    expect(projected.plan_version).toBe(12);
  });

  it('keeps legacy provider coordinates explicitly unverified without inventing hours or duration', () => {
    const legacy = savedPlanningFacts(location());

    expect(legacy.canonical_key).toBe('fixture-place');
    expect(legacy.coordinates).toMatchObject({
      origin: 'LEGACY_UNVERIFIED',
      status: 'UNKNOWN',
      value: {
        latitude: 16.06,
        longitude: 108.24,
        quality: 'LEGACY_UNVERIFIED',
      },
      evidence: null,
      stale: null,
    });
    expect(legacy.hours.value).toBeNull();
    expect(legacy.duration_minutes.value).toBeNull();
  });

  it('retains manual overrides even when a row still has a provider identity', () => {
    const manual = savedPlanningFacts(
      location({
        source: 'MANUAL',
        latitude: '16.080000',
        longitude: '108.260000',
        opening_hours: 'Unparsed user hours',
      }),
    );

    expect(manual.coordinates.origin).toBe('USER_OVERRIDE');
    expect(manual.coordinates.value).toMatchObject({
      latitude: 16.08,
      longitude: 108.26,
      quality: 'USER_REPORTED',
    });
    expect(manual.hours).toMatchObject({
      origin: 'USER_OVERRIDE',
      status: 'UNKNOWN',
      value: { raw: 'Unparsed user hours', windows: [] },
    });
    expect(manual.region.value).toBeNull();
  });

  it('reads saved planning facts in one batch and preserves two occurrences of the same selected place', async () => {
    const saved = facts();
    const activities = [
      occurrence('first-occurrence', '2026-12-08T01:00:00Z'),
      occurrence('second-occurrence', '2026-12-09T04:00:00Z'),
    ];
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM activities')) return { rows: activities };
      if (sql.includes('FROM selected_locations'))
        return { rows: [location({ planning_facts: saved })] };
      return { rows: [] };
    });
    const result = await readPlanLists({ query } as unknown as QueryClient, 'trip', 13);

    expect(result.activities.map((activity) => activity.id)).toEqual([
      'first-occurrence',
      'second-occurrence',
    ]);
    expect(result.activities.map((activity) => activity.selected_location_id)).toEqual([
      'selected-location',
      'selected-location',
    ]);
    expect(result.activities.map((activity) => activity.starts_at)).toEqual([
      '2026-12-08T01:00:00.000Z',
      '2026-12-09T04:00:00.000Z',
    ]);
    expect(result.selected_locations[0]?.planning_facts).toEqual(saved);
    expect(query).toHaveBeenCalledTimes(5);
    expect(
      query.mock.calls.filter(([sql]) => sql.includes('FROM dresscode_v11_decisions')),
    ).toHaveLength(1);
    expect(
      query.mock.calls.filter(([sql]) => sql.includes('FROM selected_locations')),
    ).toHaveLength(1);
    expect(
      query.mock.calls.find(([sql]) => sql.includes('FROM selected_locations'))?.[0],
    ).toContain('planning_facts');
  });
});
