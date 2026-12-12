import { describe, expect, it } from 'vitest';
import {
  OUTFIT_CATALOG,
  outfitById,
  outfitCatalogView,
  getOutfitReferenceImage,
  suggestOutfits,
} from './outfit-catalog';
import { normalizeOption } from './v11-domain';

describe('v13 outfit catalog integration', () => {
  it('exposes the 62 curated styles while retaining old saved IDs and exact names', () => {
    expect(OUTFIT_CATALOG).toHaveLength(62);
    expect(outfitCatalogView()).toHaveLength(62);
    expect(outfitCatalogView().some((item) => item.id === 'clean_fit')).toBe(false);
    expect(outfitById('clean_fit')?.name).toBe('Clean Fit');
    expect(outfitById('casual_nang_dong')?.name).toBe('Casual');
    expect(outfitById('do_bo_nhiet_doi')?.name).toBe('Đồ bộ nhiệt đới');
    expect(outfitById('ao-dai')?.name).toBe('Áo dài');
    expect(outfitById('european-debay')?.name).toBe('Quý tộc châu Âu');
    expect(outfitById('traditional_ao_dai')?.name).toBe('Áo dài truyền thống');
    expect(outfitCatalogView().some((item) => item.id === 'ao-dai')).toBe(false);
    expect(getOutfitReferenceImage('ao-dai')?.url).toBeTruthy();
    expect(getOutfitReferenceImage('unknown')).toBeNull();
    expect(outfitById('normcore')?.name).toBe('Normcore Everyday');
    expect(outfitById('v13:normcore')?.name).toBe('Normcore');
    expect(outfitById('nautical_casual')?.name).toBe('Nautical Casual');
    expect(outfitById('v13:nautical_casual')?.name).toBe('Nautical – Thủy thủ');
    expect(outfitCatalogView().every((item) => item.reference_image?.url)).toBe(true);
    expect(getOutfitReferenceImage('v13:normcore')?.url).toBeTruthy();
    expect(getOutfitReferenceImage('v13:nautical_casual')?.url).toBeTruthy();
  });

  it('binds new and historical IDs only to their exact garment names', () => {
    for (const outfit of [...OUTFIT_CATALOG, outfitById('ao-dai')!])
      expect(
        normalizeOption('GARMENT', {
          label: outfit.name,
          rule: { mode: 'REQUIRED', name: outfit.name },
          outfit_id: outfit.id,
        }),
      ).toMatchObject({ outfit_id: outfit.id, rule: { name: outfit.name } });
    for (const value of [
      { outfit_id: 'unknown', rule: { mode: 'REQUIRED', name: 'Áo dài' } },
      { outfit_id: 'traditional_ao_dai', rule: { mode: 'REQUIRED', name: 'Đồ tự nhập' } },
      { outfit_id: 'traditional_ao_dai', rule: { mode: 'FREE' } },
      { outfit_id: 1, rule: { mode: 'REQUIRED', name: 'Áo dài' } },
      {
        outfit_id: 'traditional_ao_dai',
        rule: { mode: 'REQUIRED', name: 'Áo dài truyền thống' },
        reference_image: { url: 'https://example.com' },
      },
    ])
      expect(() => normalizeOption('GARMENT', { label: 'Option', ...value })).toThrow(
        'VALIDATION_FAILED',
      );
    expect(
      normalizeOption('GARMENT', {
        label: 'Custom',
        rule: { mode: 'REQUIRED', name: 'Đồ tự nhập' },
        outfit_id: null,
      }),
    ).toMatchObject({ outfit_id: null });
  });

  it('never uses a trip name as a location or activity fallback', () => {
    expect(suggestOutfits([], 'Huế')).toEqual([]);
  });
});
