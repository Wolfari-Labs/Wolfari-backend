import { describe, expect, it } from 'vitest';
import {
  DRESSCODE_V13_DATA,
  DRESSCODE_V13_DESTINATION_BY_ID,
  DRESSCODE_V13_MAPPINGS,
  DRESSCODE_V13_OUTFIT_IDS,
  DRESSCODE_V13_STYLES,
  dresscodeV13CatalogView,
  validateDresscodeV13Dataset,
  v13SourceStyleById,
  v13StyleById,
  v13StylePersistenceId,
} from './dresscode-v13-catalog';
import {
  DRESSCODE_V13_DESTINATION_BINDINGS,
  DESTINATION_RULES,
  DISABLED_DESTINATIONS,
  v13DestinationIdForPlace,
} from './dresscode-v13-destinations';

describe('v13 source catalog', () => {
  it('exposes the curated library while preserving every source and added persistence identity', () => {
    expect(DRESSCODE_V13_DATA.styles).toHaveLength(77);
    expect(DRESSCODE_V13_STYLES).toHaveLength(62);
    expect(DRESSCODE_V13_OUTFIT_IDS).toHaveLength(78);
    expect(new Set(DRESSCODE_V13_OUTFIT_IDS)).toEqual(
      new Set([
        ...DRESSCODE_V13_DATA.styles.map((style) => v13StylePersistenceId(style.id)),
        'do_bo_nhiet_doi',
      ]),
    );
    expect(DRESSCODE_V13_STYLES.filter((style) => /casual/i.test(style.name))).toEqual([
      expect.objectContaining({ id: 'casual_nang_dong', name: 'Casual' }),
    ]);
    for (const id of ['retro_tracksuit_90s', 'clean_fit', 'korean_casual'])
      expect(DRESSCODE_V13_STYLES.some((style) => style.id === id)).toBe(false);
    expect(v13StyleById('retro_tracksuit_90s')?.name).toBe('Retro Tracksuit 90s');
    expect(v13StyleById('clean_fit')?.name).toBe('Clean Fit');
    expect(DRESSCODE_V13_STYLES).toContainEqual(
      expect.objectContaining({ id: 'do_bo_nhiet_doi', name: 'Đồ bộ nhiệt đới' }),
    );
    expect(DRESSCODE_V13_DATA.category_candidates).toHaveLength(35);
    expect(DRESSCODE_V13_DATA.destination_candidates).toHaveLength(20);
    expect(() => validateDresscodeV13Dataset(DRESSCODE_V13_DATA)).not.toThrow();
    const broken = structuredClone(DRESSCODE_V13_DATA);
    broken.recommendation_pairs[0]!.style_id = 'missing-style';
    expect(() => validateDresscodeV13Dataset(broken)).toThrow('Unknown v13 style reference');
  });

  it('separates renamed styles from historical persisted identities', () => {
    expect(v13StylePersistenceId('normcore')).toBe('v13:normcore');
    expect(v13StyleById('normcore')).toBeUndefined();
    expect(v13StyleById('v13:normcore')?.name).toBe('Normcore');
    expect(v13StyleById('nautical_casual')).toBeUndefined();
    expect(v13StyleById('v13:nautical_casual')?.name).toBe('Nautical – Thủy thủ');
    expect(v13StyleById('korean_casual')?.name).toBe('Korean Casual');
    expect(v13SourceStyleById('normcore')?.name).toBe('Normcore');
  });

  it('deduplicates display identities without dropping the more specific source conditions', () => {
    expect(DRESSCODE_V13_MAPPINGS).toHaveLength(154);
    expect(
      DRESSCODE_V13_MAPPINGS.reduce((total, mapping) => total + mapping.variants.length, 0),
    ).toBe(157);
    const visibleIds = new Set(DRESSCODE_V13_STYLES.map((style) => style.id));
    expect(DRESSCODE_V13_MAPPINGS.every((mapping) => visibleIds.has(mapping.outfit_id))).toBe(true);
    expect(
      new Set(
        DRESSCODE_V13_MAPPINGS.map((mapping) =>
          JSON.stringify([mapping.scope, mapping.scope_id, mapping.style_id]),
        ),
      ).size,
    ).toBe(DRESSCODE_V13_MAPPINGS.length);
    for (const [destination, styleId] of [
      ['da_lat_cau_dat', 'preppy_hoc_duong'],
      ['da_lat_cau_dat', 'cottagecore_dong_que'],
      ['phu_quoc_beach', 'do_bo_di_bien'],
    ]) {
      const mappings = DRESSCODE_V13_MAPPINGS.filter(
        (mapping) =>
          mapping.scope === 'Destination' &&
          mapping.scope_id === destination &&
          mapping.style_id === styleId,
      );
      expect(mappings).toHaveLength(1);
      expect(mappings[0]!.variants).toHaveLength(2);
      expect(new Set(mappings[0]!.variants.map((variant) => variant.trigger)).size).toBe(2);
    }
  });

  it('shows external references without upgrading editorial review or trend evidence', () => {
    const view = dresscodeV13CatalogView();
    expect(view.every((style) => style.reference_image?.usage_status === 'REFERENCE_ONLY')).toBe(
      true,
    );
    expect(view.every((style) => style.image_status === 'REFERENCE_ONLY')).toBe(true);
    expect(view.every((style) => style.trend_status === 'UNVERIFIED')).toBe(true);
    expect(DRESSCODE_V13_DATA.styles.every((style) => style.image_status === 'CHƯA DUYỆT')).toBe(
      true,
    );
    for (const style of view) {
      expect(style.reference_image?.url).toMatch(/^https:\/\//);
      expect(style.reference_image?.source_url).toMatch(/^https:\/\//);
      expect(style.reference_image?.attribution).toBeTruthy();
      expect(style.reference_image?.review_status).toBeTruthy();
    }
    expect(JSON.stringify(view)).not.toContain('image_candidate');
    const original = view[0]!.reference_image!.url;
    view[0]!.reference_image!.url = 'https://invalid.example/mutated.jpg';
    expect(dresscodeV13CatalogView()[0]!.reference_image!.url).toBe(original);
  });

  it('keeps unmapped styles searchable while distinguishing them from automatic candidates', () => {
    const libraryOnly = DRESSCODE_V13_STYLES.filter((style) => style.catalog_only);
    expect(libraryOnly).toHaveLength(20);
    for (const id of ['anime_cosplay', 'do_bo_nhiet_doi'])
      expect(libraryOnly.some((style) => style.style_id === id)).toBe(true);
    const view = dresscodeV13CatalogView();
    view[0]!.outfit_examples.push('changed on caller');
    expect(dresscodeV13CatalogView()[0]!.outfit_examples).not.toContain('changed on caller');
  });

  it('activates exactly the 18 local rules and excludes only Da Lat and Bau Trang', () => {
    expect(new Set(DESTINATION_RULES.map(([id]) => id))).toEqual(
      new Set(DRESSCODE_V13_DESTINATION_BY_ID.keys()),
    );
    expect(DRESSCODE_V13_DESTINATION_BY_ID.size).toBe(18);
    for (const row of DRESSCODE_V13_DESTINATION_BINDINGS) {
      expect(DRESSCODE_V13_DESTINATION_BY_ID.has(row.destination_id)).toBe(true);
      expect(v13DestinationIdForPlace(row.provider, row.provider_place_id)).toBe(
        row.destination_id,
      );
    }
  });

  it('uses reviewed provider pairs without promoting a whole park to a more specific destination', () => {
    expect(v13DestinationIdForPlace('WOLFARI', 'dn-pho-co-hoi-an')).toBe('hoi_an_old_town');
    expect(v13DestinationIdForPlace('WOLFARI', 'dn-ba-na-hills')).toBeNull();
    expect(v13DestinationIdForPlace('GOOGLE', 'dn-pho-co-hoi-an')).toBeNull();
    expect(v13DestinationIdForPlace('WOLFARI', 'Phố cổ Hội An')).toBeNull();
    expect(v13DestinationIdForPlace(null, 'dn-pho-co-hoi-an')).toBeNull();
    expect(
      new Set([
        ...DRESSCODE_V13_DESTINATION_BINDINGS.map((binding) => binding.destination_id),
        ...DESTINATION_RULES.map(([id]) => id),
        ...DISABLED_DESTINATIONS,
      ]),
    ).toEqual(
      new Set(DRESSCODE_V13_DATA.destination_candidates.map((destination) => destination.id)),
    );
  });
});
