import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { dresscodeRoute } from '../../../apps/api-gateway/src/dresscode-proxy';
import { dressImageRoute } from '../../../apps/api-gateway/src/dress-code-image-http';

const spec = JSON.parse(readFileSync(resolve('docs/api/dresscode.openapi.json'), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
const id = '10000000-0000-4000-8000-000000000001';
const validate = (name: string, value: unknown) => {
  const check = ajv.compile({ $ref: `#/components/schemas/${name}`, components: spec.components });
  expect(check(value), JSON.stringify(check.errors)).toBe(true);
};

describe('typed Dresscode executable REST contract', () => {
  it('resolves every schema and documents only routed operations', () => {
    for (const name of Object.keys(spec.components.schemas))
      ajv.compile({ $ref: `#/components/schemas/${name}`, components: spec.components });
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
});
