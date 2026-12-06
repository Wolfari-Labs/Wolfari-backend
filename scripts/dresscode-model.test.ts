import { describe, expect, it, vi } from 'vitest';
import { parseArguments, feedbackComparisons, approveModel } from './dresscode-model.mjs';

describe('dresscode offline model CLI', () => {
  it('requires an audited operator and explicit activation flag', () => {
    expect(() => parseArguments(['approve', '--model', 'candidate'])).toThrow();
    expect(() => parseArguments(['review', '--operator', 'admin', '--activate'])).toThrow();
    expect(parseArguments(['approve', '--operator', 'admin', '--model', 'candidate'])).toEqual({
      action: 'approve',
      operator: 'admin',
      model: 'candidate',
    });
    expect(
      parseArguments(['approve', '--operator', 'admin', '--model', 'candidate', '--activate'])
        .activate,
    ).toBe(true);
  });
  it('exports pseudonymous full-weather comparisons and records exclusions for mixed weather', () => {
    const row = {
      id: 'feedback',
      participant_hash: 'a'.repeat(64),
      color_a: 'black',
      color_b: 'white',
      chosen_color_id: 'white',
      created_at: new Date('2026-12-07'),
      context_snapshot: {
        trip_group: 'b'.repeat(64),
        scope_type: 'ACTIVITY',
        activities: [
          {
            id: 'private-activity-id',
            category: 'museum',
            environment: 'OUTDOOR',
            title: 'private title',
          },
        ],
        color_a: { features: { d: 0.8, w: 0.5, weather_coverage: 1 } },
        color_b: { features: { d: 0.5, w: 1, weather_coverage: 1 } },
        per_activity_breakdown: [
          { category: 'museum', environment: 'OUTDOOR', weather_provenance: { tag: 'HOT_SUNNY' } },
        ],
      },
    };
    const result = feedbackComparisons([
      row,
      {
        ...row,
        context_snapshot: {
          ...row.context_snapshot,
          color_a: { features: { d: 0.8, w: 0.5, weather_coverage: 0.5 } },
        },
      },
    ]);
    expect(result.included).toHaveLength(1);
    expect(result.exclusions.no_full_weather).toBe(1);
    expect(result.included[0]).toMatchObject({
      chosen: 'B',
      category: 'museum',
      weather_tag: 'HOT_SUNNY',
    });
    expect(JSON.stringify(result.included)).not.toContain('private');
  });
  it('refuses approval when no independent validation improved or the incumbent changed', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('WHERE is_active')) return { rows: [{ model_version: 'new-incumbent' }] };
      if (sql.includes('WHERE model_version='))
        return {
          rows: [
            {
              model_version: 'candidate',
              status: 'candidate',
              evaluation: {
                status: 'PENDING_APPROVAL',
                incumbent_model_version: 'old-incumbent',
              },
            },
          ],
        };
      return { rows: [] };
    });
    await expect(
      approveModel({ travel: { query }, model: 'candidate', operator: 'admin', activate: true }),
    ).rejects.toThrow('CANDIDATE_NOT_ELIGIBLE');
    expect(query).toHaveBeenCalledWith('ROLLBACK');
    expect(query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
  });
});
