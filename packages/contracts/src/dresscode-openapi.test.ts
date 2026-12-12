import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { dresscodeRoute } from '../../../apps/api-gateway/src/dresscode-proxy';
import { dressImageRoute } from '../../../apps/api-gateway/src/dress-code-image-http';
import {
  activeOutfitCatalogView,
  recommendOutfits,
} from '../../../apps/trip-workspace-service/src/dresscode/concept-recommendation';
import { dresscodeV13CatalogView } from '../../../apps/trip-workspace-service/src/dresscode/dresscode-v13-catalog';
import { recommendOutfits as recommendV13Outfits } from '../../../apps/trip-workspace-service/src/dresscode/dresscode-v13-recommendation';

const spec = JSON.parse(readFileSync(resolve('docs/api/dresscode.openapi.json'), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
const id = '10000000-0000-4000-8000-000000000001';
const validators = new Map<string, ReturnType<typeof ajv.compile>>();
const schema = (name: string) => {
  let check = validators.get(name);
  if (!check) {
    check = ajv.compile({ $ref: `#/components/schemas/${name}`, components: spec.components });
    validators.set(name, check);
  }
  return check;
};
const validate = (name: string, value: unknown) => {
  const check = schema(name);
  expect(check(value), JSON.stringify(check.errors)).toBe(true);
};

describe('typed Dresscode executable REST contract', () => {
  it('requires cancellation before deletion and releases the scope without deleting history', () => {
    const proposalPath = '/trips/{tripId}/dresscode/proposals/{proposalId}';
    const cancellation = spec.paths[`${proposalPath}/cancel`].post;
    const deletion = spec.paths[proposalPath].delete;
    expect(cancellation.description).toContain('DRAFT, VOTING, CLOSED and CONFIRMED');
    expect(cancellation.description).toContain('active decisions end atomically');
    expect(cancellation.description).toContain('until an explicit delete operation');
    expect(deletion.description).toContain('only a CANCELLED proposal');
    expect(deletion.description).toContain('PROPOSAL_NOT_CANCELLED');
    expect(deletion.description).toContain('including when it is already CONFIRMED');
    expect(spec.paths['/trips/{tripId}/dresscode/proposals'].post.description).toContain(
      'Cancel the existing Dresscode first to release its scope',
    );
    expect(spec.paths[proposalPath].patch.description).toContain(
      'deleting the resulting CANCELLED entry is optional',
    );
    expect(JSON.stringify(spec.paths)).not.toMatch(
      /Delete the existing Dresscode first|delete it before creating a new proposal/,
    );
    expect(
      dresscodeRoute('POST', `/api/v1/trips/${id}/dresscode/proposals/${id}/cancel`),
    ).toMatchObject({ action: 'CANCEL_PROPOSAL', resourceId: id });
    expect(dresscodeRoute('DELETE', `/api/v1/trips/${id}/dresscode/proposals/${id}`)).toMatchObject(
      { action: 'DELETE_PROPOSAL', resourceId: id },
    );
  });

  it('documents an absolute majority of complete replacement ballots at the published deadline', () => {
    validate('TypedDresscodeReplacementVote', {
      eligible_voter_count: 6,
      required_votes: 4,
      deadline_at: '2026-12-12T12:00:00.000Z',
      deadline_reached: true,
      majority_option_ids: { COLOR: [id], GARMENT: [id] },
      has_majority: true,
      support_count: 4,
    });
    expect(spec.components.schemas.TypedDresscodeProposal.properties.replacement_vote).toEqual({
      $ref: '#/components/schemas/TypedDresscodeReplacementVote',
    });
    expect(
      schema('TypedDresscodeReplacementVote')({
        eligible_voter_count: 6,
        required_votes: 0,
        deadline_at: null,
        deadline_reached: false,
        majority_option_ids: {},
        has_majority: false,
        support_count: 0,
      }),
    ).toBe(false);
  });
  it('accepts all curated v13 external image references and its three-choice response', () => {
    const catalog = dresscodeV13CatalogView();
    expect(catalog).toHaveLength(62);
    for (const style of catalog) {
      validate('TypedOutfitCatalogItem', style);
      validate('TypedDresscodeOption', {
        label: style.name,
        value: { mode: 'REQUIRED', name: style.name },
        outfit_id: style.id,
      });
      expect(style.reference_image?.usage_status).toBe('REFERENCE_ONLY');
      validate('TypedOutfitReferenceImage', style.reference_image);
    }
    const result = recommendV13Outfits(
      [
        {
          id,
          activity_type: 'PHOTOGRAPHY',
          provider: 'WOLFARI',
          provider_place_id: 'dn-pho-co-hoi-an',
          metadata: { category: 'old_quarter' },
          plan_date: '2026-12-10',
        },
      ],
      'ACTIVITY',
      { as_of: '2026-12-10' },
    );
    expect(result.outfits.length + result.discovery_outfits.length).toBe(3);
    expect(result.top_scored_outfits).toHaveLength(3);
    expect(result.outfits[0]?.id).toBe('casual_nang_dong');
    expect(result.discovery_outfits.some((outfit) => outfit.id === 'ao_dai')).toBe(true);
    validate('TypedOutfitLibrary', {
      ...result,
      schema_version: 2,
      plan_version: 3,
      scope: {
        scope_type: 'ACTIVITY',
        scope_key: `ACTIVITY:${id}`,
        target_id: id,
        plan_date: null,
        session: null,
        selection_mode: 'ALL',
        activity_ids: [],
      },
      catalog,
      assets: [],
    });
    validate('TypedOutfitVisitContext', {
      activity_id: id,
      place_type_tags: ['waterfall', 'trailhead'],
    });
    expect(spec.components.schemas.TypedOutfitLibrary.properties.top_scored_outfits).toMatchObject({
      type: 'array',
      maxItems: 3,
      items: { $ref: '#/components/schemas/TypedOutfitSuggestion' },
    });
  });
  it('documents shared combination identities and atomic complete-pair contributions', () => {
    validate('TypedDresscodeOption', {
      label: 'Tự do',
      value: { mode: 'FREE' },
      combination_id: id,
    });
    validate('TypedDresscodeAddCombination', {
      schema_version: 2,
      expected_plan_version: 1,
      color: { label: 'Tự do', value: { mode: 'FREE' } },
      garment: { label: 'Áo dài', value: { mode: 'REQUIRED', name: 'Áo dài' } },
    });
    expect(
      dresscodeRoute('POST', `/api/v1/trips/${id}/dresscode/proposals/${id}/combinations`),
    ).toMatchObject({ action: 'ADD_COMBINATION', resourceId: id });
  });
  it('describes contextual outfit reads, attributed references and cleared catalog identities', () => {
    const reference_image = {
      url: 'https://example.com/ao-dai.jpg',
      source_url: 'https://example.com/source',
      attribution: 'Example source',
      usage_status: 'REFERENCE_ONLY',
    };
    const item = { id: 'traditional_ao_dai', name: 'Áo dài truyền thống', reference_image };
    validate('TypedOutfitLibrary', {
      schema_version: 2,
      plan_version: 3,
      scope: {
        scope_type: 'TRIP',
        scope_key: 'TRIP',
        selection_mode: 'ALL',
        activity_ids: [],
        target_id: null,
        plan_date: null,
        session: null,
      },
      outfits: [{ ...item, matched_activity_ids: [id], reason: 'Verified activity context' }],
      catalog: [item],
      assets: [],
      reason: 'READY',
    });
    for (const outfit_id of ['ao-dai', null])
      validate('TypedDresscodeOption', {
        label: 'Áo dài',
        value: { mode: 'REQUIRED', name: 'Áo dài' },
        outfit_id,
        reference_image: outfit_id ? reference_image : null,
      });
    const operation = spec.paths['/trips/{tripId}/dresscode/outfit-library'].get;
    expect(operation.responses['200'].content['application/json'].schema.properties.data.$ref).toBe(
      '#/components/schemas/TypedOutfitLibrary',
    );
    expect(
      operation.parameters.find((parameter: { name: string }) => parameter.name === 'activity_ids'),
    ).toMatchObject({ in: 'query', style: 'form', explode: false });
    expect(operation.parameters.map((parameter: { name: string }) => parameter.name)).toEqual(
      expect.arrayContaining(['scope_type', 'plan_date', 'session', 'expected_plan_version']),
    );
  });

  it('accepts all 38 imported concepts, top-three results and link-only image references', () => {
    const catalog = activeOutfitCatalogView();
    expect(catalog).toHaveLength(38);
    for (const item of catalog) validate('TypedOutfitCatalogItem', item);
    const recommendation = recommendOutfits(
      [
        {
          id,
          activity_type: 'OTHER',
          provider: null,
          provider_place_id: null,
          metadata: {},
          plan_date: '2026-12-09',
          place_type_tags: ['old_town'],
          planned_duration_hours: 1,
        },
      ],
      'ACTIVITY',
    );
    expect(recommendation.outfits).toHaveLength(3);
    expect(recommendation.discovery_outfits.length).toBeGreaterThan(0);
    for (const item of [...recommendation.outfits, ...recommendation.discovery_outfits])
      validate('TypedOutfitSuggestion', item);
    validate('TypedOutfitLibraryInput', {
      schema_version: 2,
      scope_type: 'ACTIVITY',
      target_id: id,
      expected_plan_version: 1,
      per_visit_contexts: [{ activity_id: id, planned_duration_hours: 1 }],
    });
    expect(recommendation.missing_context.flatMap((item) => item.fields)).not.toContain(
      'walking_level',
    );
    const context = schema('TypedOutfitVisitContext');
    expect(context({ activity_id: id, walking_level: 1 })).toBe(false);
    const reference = catalog.find((item) => item.id === 'ngu_than_hue')!.reference_image!;
    expect(reference).toMatchObject({ usage_status: 'LINK_ONLY', url: null });
    validate('TypedOutfitReferenceImage', reference);
    const check = schema('TypedOutfitReferenceImage');
    expect(check({ ...reference, url: 'https://example.com/unlicensed.jpg' })).toBe(false);
    expect(
      spec.paths['/trips/{tripId}/dresscode/outfit-library'].post.parameters.some(
        (parameter: { name: string }) => parameter.name === 'Idempotency-Key',
      ),
    ).toBe(false);
  });

  it('resolves every schema and documents only routed operations', () => {
    for (const name of Object.keys(spec.components.schemas)) schema(name);
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of Object.keys(item as object).filter((key) =>
        /^(get|post|put|patch|delete)$/.test(key),
      )) {
        const prefix = new URL(spec.servers[0].url, 'http://localhost').pathname.replace(/\/$/, '');
        const target = (prefix + path).replace(/\{[^}]+\}/g, id);
        expect(
          dressImageRoute(target) ?? dresscodeRoute(method.toUpperCase(), target),
          `${method} ${path}`,
        ).toBeTruthy();
      }
    }
  });

  it('accepts each rule mode including the shared FREE and INHERIT values', () => {
    for (const value of [
      { mode: 'FREE' },
      { mode: 'INHERIT' },
      { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } },
      { mode: 'REQUIRED', name: 'Áo dài', accepted_variants: ['Truyền thống'] },
      { mode: 'RECOMMENDED', name: 'Áo nhóm', accepted_variants: ['Tay ngắn'] },
    ])
      validate('TypedDresscodeOption', { label: 'Phương án', value, media_ids: [] });
  });

  it('documents and accepts an explicit FREE color in poll creation and contributions', () => {
    validate('TypedDresscodeOpenPoll', {
      schema_version: 2,
      proposal_id: id,
      closes_at: '2026-12-22T12:00:00Z',
      expected_plan_version: 1,
      questions: [
        {
          attribute: 'COLOR',
          options: [
            {
              label: 'Trắng',
              value: { mode: 'FIXED', primary_color: { name_vi: 'Trắng', hex: '#FFFFFF' } },
            },
            { label: 'Tự do', value: { mode: 'FREE' } },
          ],
        },
      ],
    });
    validate('TypedDresscodeAddOption', {
      schema_version: 2,
      attribute: 'COLOR',
      label: 'Tự do',
      value: { mode: 'FREE' },
      expected_plan_version: 1,
    });
    expect(spec.components.schemas.TypedDresscodeOpenPoll.description).toContain(
      'FIXED or FREE color',
    );
    expect(spec.components.schemas.TypedDresscodeAddOption.description).toContain(
      'FIXED or FREE for COLOR',
    );
  });

  it('allows garment choices without accepted variants and preserves historical variants', () => {
    for (const mode of ['REQUIRED', 'RECOMMENDED']) {
      for (const variants of [undefined, [], ['Áo dài cách tân']]) {
        const value = {
          mode,
          name: 'Áo dài',
          ...(variants === undefined ? {} : { accepted_variants: variants }),
        };
        validate('TypedDresscodeGarment', value);
        validate('TypedDresscodeAddOption', {
          schema_version: 2,
          attribute: 'GARMENT',
          label: 'Áo dài',
          value,
          expected_plan_version: 1,
        });
      }
    }
    const garment = ajv.compile({
      $ref: '#/components/schemas/TypedDresscodeGarment',
      components: spec.components,
    });
    for (const accepted_variants of [
      null,
      '',
      [''],
      Array.from({ length: 21 }, (_, i) => `Áo ${i}`),
    ])
      expect(garment({ mode: 'REQUIRED', name: 'Áo dài', accepted_variants })).toBe(false);
    expect(garment({ mode: 'REQUIRED' })).toBe(false);
    expect(garment({ mode: 'REQUIRED', name: '' })).toBe(false);
  });

  it('represents UNSET with nulls and preserves per-attribute POLL provenance', () => {
    const unset = { mode: 'UNSET', rule: null, source: null, inheritance_path: [] };
    validate('TypedDresscodeEffective', {
      activity_id: id,
      plan_date: null,
      color: unset,
      garment: unset,
    });
    validate('TypedDresscodeEffectiveAttribute', {
      mode: 'FREE',
      rule: { mode: 'FREE' },
      inheritance_path: [],
      source: {
        scope_type: 'TRIP',
        scope_key: 'TRIP',
        decision_id: id,
        provenance: { origin: 'POLL', poll_id: id, option_id: id, source_decision_id: id },
      },
    });
  });

  it('keeps zero votes distinct from tied winners and accepts resolved automatic sessions', () => {
    validate('TypedDresscodeTally', {
      counts: { [id]: 0 },
      total_votes: 0,
      winning_option_ids: [],
      tied: false,
    });
    validate('TypedDresscodeActivity', {
      id,
      title: 'Hoạt động',
      plan_date: '2026-12-09',
      local_hour: 9,
      session: 'MORNING',
      manual_session: null,
      session_source: 'AUTO',
    });
    validate('TypedDresscodeActivity', {
      id,
      title: 'Chưa xếp giờ',
      plan_date: null,
      local_hour: null,
      session: null,
      manual_session: null,
      session_source: 'AUTO',
    });
  });

  it('rejects multiple primary colors and injected actor or result fields', () => {
    const color = ajv.compile({
      $ref: '#/components/schemas/TypedDresscodeColor',
      components: spec.components,
    });
    expect(color({ mode: 'FIXED', colors: [{ hex: '#FFFFFF' }, { hex: '#000000' }] })).toBe(false);
    const vote = ajv.compile({
      $ref: '#/components/schemas/TypedDresscodeVote',
      components: spec.components,
    });
    expect(
      vote({
        schema_version: 2,
        answers: [{ attribute: 'COLOR', option_id: id }],
        actor_user_id: id,
      }),
    ).toBe(false);
    expect(
      vote({
        schema_version: 2,
        answers: [{ attribute: 'COLOR', option_id: id }],
        winning_option_ids: [id],
      }),
    ).toBe(false);
  });

  it('documents read-only typed color previews separately from saved legacy recommendations', () => {
    const operation = spec.paths['/trips/{tripId}/dresscode/recommendations'].post;
    expect(
      operation.parameters.find((item: { name: string }) => item.name === 'Idempotency-Key')
        ?.required,
    ).toBe(false);
    expect(operation.responses['200'].content['application/json'].schema.properties.data.$ref).toBe(
      '#/components/schemas/TypedColorSuggestions',
    );
    expect(operation.responses['201'].content['application/json'].schema.properties.data.$ref).toBe(
      '#/components/schemas/Recommendation',
    );
    validate('TypedColorSuggestionsInput', {
      schema_version: 2,
      scope_type: 'DAY',
      plan_date: '2026-12-09',
      selection_mode: 'SELECTED',
      activity_ids: [id],
    });
    const color = { id: 'white', name_vi: 'Trắng', hex: '#FFFFFF', score_index: 50, coverage: 1 };
    validate('TypedColorSuggestions', {
      schema_version: 2,
      plan_version: 4,
      scope: { scope_type: 'TRIP', scope_key: 'TRIP', selection_mode: 'ALL', activity_ids: [] },
      status: 'READY',
      primary_color: color,
      alternatives: [],
      ranking: [color],
    });
    const input = ajv.compile({
      $ref: '#/components/schemas/TypedColorSuggestionsInput',
      components: spec.components,
    });
    for (const field of ['weather', 'activities', 'actor_user_id', 'primary_color'])
      expect(input({ schema_version: 2, scope_type: 'TRIP', [field]: {} })).toBe(false);
  });
});
