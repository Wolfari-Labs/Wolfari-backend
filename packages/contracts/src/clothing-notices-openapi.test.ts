import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { dresscodeRoute } from '../../../apps/api-gateway/src/dresscode-proxy';
import {
  aggregateNotices,
  evaluateActivity,
} from '../../../apps/travel-intelligence-service/src/clothing-notices/engine';
import type {
  ResolvedActivity,
  WeatherEvidence,
} from '../../../apps/travel-intelligence-service/src/clothing-notices/domain';

const spec = JSON.parse(
  readFileSync(resolve(process.cwd(), 'docs/api/dresscode.openapi.json'), 'utf8'),
);
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
const validate = (name: string, value: unknown) => {
  const validator = ajv.compile({
    $ref: '#/components/schemas/' + name,
    components: spec.components,
  });
  return { valid: validator(value), errors: validator.errors };
};
const id = '10000000-0000-4000-8000-000000000001';
const otherId = '10000000-0000-4000-8000-000000000002';
const day = '2026-12-08';
const now = new Date('2026-12-07T03:00:00Z');
const activity = (category: string, activityId = id): ResolvedActivity => ({
  id: activityId,
  category,
  day_key: day,
  exposure: category === 'temple' ? 'MIXED' : 'OUTDOOR',
  latitude: 16.06,
  longitude: 108.22,
});
const result = (activities: ReturnType<typeof evaluateActivity>[]) => ({
  ...aggregateNotices(activities),
  plan_version: 12,
  scope: {
    scope_type: 'TRIP',
    scope_key: 'TRIP',
    target_id: null,
    plan_date: null,
    session: null,
  },
});

describe('clothing notices preview OpenAPI', () => {
  it('documents a POST read with the real route, no operation key and a 200 response', () => {
    const path = '/trips/{tripId}/dresscode/clothing-notices/preview';
    const operation = spec.paths[path].post;
    expect(dresscodeRoute('POST', '/api/v1' + path.replace('{tripId}', id))).toEqual({
      tripId: id,
      action: 'PREVIEW_CLOTHING_NOTICES',
      status: 200,
      resourceId: undefined,
    });
    expect(dresscodeRoute('GET', '/api/v1' + path.replace('{tripId}', id))).toBeNull();
    expect(operation.parameters.map((parameter: { name: string }) => parameter.name)).toEqual([
      'tripId',
    ]);
    expect(Object.keys(operation.responses)).toEqual(['200', '400', '401', '404', '409', '503']);
  });

  it('accepts existing scopes and rejects behavior, weather and identity injection', () => {
    for (const value of [
      { scope_type: 'ACTIVITY', target_id: id },
      { scope_type: 'DAY', plan_date: day, activity_ids: [id, otherId] },
      { scope_type: 'DAY', target_id: day },
      { scope_type: 'SESSION', plan_date: day, session: 'AFTERNOON' },
      { scope_type: 'TRIP' },
    ])
      expect(validate('ClothingNoticesPreviewInput', value).valid).toBe(true);
    for (const value of [
      { scope_type: 'ACTIVITY', target_id: id, activity_ids: [id] },
      { scope_type: 'DAY', plan_date: '2026-02-30' },
      { scope_type: 'DAY', plan_date: null },
      { scope_type: 'SESSION', plan_date: day },
      { scope_type: 'TRIP', plan_date: day },
      { scope_type: 'TRIP', activity_ids: [] },
      { scope_type: 'TRIP', activity_ids: [id, id] },
      { scope_type: 'TRIP', waterEntry: true },
      { scope_type: 'TRIP', activity_type: 'SWIMMING' },
      { scope_type: 'TRIP', category: 'beach' },
      { scope_type: 'TRIP', weather: { rain_probability: 1 } },
      { scope_type: 'TRIP', actor_user_id: id },
    ])
      expect(validate('ClothingNoticesPreviewInput', value).valid).toBe(false);
  });

  it('enforces a non-truncating 200-ID request limit', () => {
    const ids = Array.from(
      { length: 201 },
      (_, index) => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    expect(
      validate('ClothingNoticesPreviewInput', {
        scope_type: 'TRIP',
        activity_ids: ids.slice(0, 200),
      }).valid,
    ).toBe(true);
    expect(
      validate('ClothingNoticesPreviewInput', { scope_type: 'TRIP', activity_ids: ids }).valid,
    ).toBe(false);
  });

  it('accepts actual category results, shared references and conditional advisories', () => {
    const categoryResults = result([
      evaluateActivity(activity('temple'), undefined, now),
      evaluateActivity(activity('beach', otherId), undefined, now),
    ]);
    expect(validate('ClothingNoticesPreview', categoryResults)).toEqual({
      valid: true,
      errors: null,
    });
    expect(categoryResults.advisories).toHaveLength(1);
    const sharedResults = result([
      evaluateActivity(activity('beach'), undefined, now),
      evaluateActivity(activity('beach', otherId), undefined, now),
    ]);
    expect(sharedResults.shared_notices).toHaveLength(1);
    expect(validate('ClothingNoticesPreview', sharedResults)).toEqual({
      valid: true,
      errors: null,
    });
  });

  it('accepts Weather provenance from the engine while excluding retired rule IDs', () => {
    const evidence: WeatherEvidence = {
      scope: 'DAY',
      provider: 'OPEN_METEO',
      fetched_at: now.toISOString(),
      stale: false,
      is_mock: false,
      day_key: day,
      timezone: 'Asia/Ho_Chi_Minh',
      point: { latitude: 16.06, longitude: 108.22 },
      samples: [{ uv_index: 5, rain_probability: 0.8 }],
    };
    const weatherResults = result([
      evaluateActivity(activity('park'), evidence, now),
      evaluateActivity(activity('walking_street', otherId), evidence, now),
    ]);
    expect(weatherResults.shared_notices).toHaveLength(2);
    expect(validate('ClothingNoticesPreview', weatherResults)).toEqual({
      valid: true,
      errors: null,
    });
    const notice = weatherResults.by_activity[0]!.all[0]!;
    for (const rule_id of [
      'A13_WALK',
      'A14_SWIM_VIS',
      'X01_CAVE_TREK',
      'X03_HEAT_UV_INSECT',
      'X05_HEAT_INSECT',
    ])
      expect(validate('ClothingNotice', { ...notice, rule_id }).valid).toBe(false);
    expect(
      validate('ClothingActivityNotices', {
        ...weatherResults.by_activity[0],
        visible: Array.from({ length: 4 }, () => notice),
      }).valid,
    ).toBe(false);
  });
});
