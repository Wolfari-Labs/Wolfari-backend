import { ACTIVE_CONCEPT_CATALOG, type OutfitActivityContext } from './concept-recommendation';
import { OUTFIT_ASSETS } from './outfit-assets';
import {
  DRESSCODE_V13_STYLES,
  dresscodeV13CatalogView,
  v13StyleById,
} from './dresscode-v13-catalog';
import { recommendOutfits } from './dresscode-v13-recommendation';

export { DRESSCODE_V13_PLACE_TYPE_LABELS_VI as PLACE_TYPE_LABELS_VI } from './dresscode-v13-policy';
export { DRESSCODE_V13_CATALOG_VERSION as CONCEPT_CATALOG_VERSION } from './dresscode-v13-catalog';
export {
  DRESSCODE_V13_MODEL_VERSION as CONCEPT_MODEL_VERSION,
  recommendOutfits,
} from './dresscode-v13-recommendation';
export type {
  ConceptCatalogItem,
  ConceptRecommendationResult,
  ConceptSuggestion,
  OutfitActivityContext,
  RecommendationScopeType,
} from './concept-recommendation';

/** v13 is current; every exact historical v4 and legacy reference remains readable. */
export const OUTFIT_CATALOG = DRESSCODE_V13_STYLES;
export type OutfitId = string;

/** Preserved name/ID pairs for options and decisions saved before the v4 import. */
const LEGACY_OUTFIT_CATALOG = [
  {
    id: 'ao-dai',
    name: 'Áo dài',
    recommended_colors: [
      { name_vi: 'Trắng ngà', hex: '#F4EBDD' },
      { name_vi: 'Đỏ gạch', hex: '#A34832' },
    ],
  },
  {
    id: 'ao-ngu-than',
    name: 'Áo ngũ thân',
    recommended_colors: [
      { name_vi: 'Xanh trầm', hex: '#274C66' },
      { name_vi: 'Kem', hex: '#F2E8D5' },
    ],
  },
  {
    id: 'ao-ba-ba',
    name: 'Áo bà ba',
    recommended_colors: [
      { name_vi: 'Nâu', hex: '#68483B' },
      { name_vi: 'Kem', hex: '#D9C3A5' },
    ],
  },
  {
    id: 'ao-tu-than',
    name: 'Áo tứ thân',
    recommended_colors: [
      { name_vi: 'Nâu đất', hex: '#8E5B3F' },
      { name_vi: 'Kem', hex: '#EADCC6' },
    ],
  },
  {
    id: 'ao-nhat-binh',
    name: 'Áo Nhật Bình',
    recommended_colors: [
      { name_vi: 'Đỏ trầm', hex: '#7F2337' },
      { name_vi: 'Xanh cổ vịt', hex: '#234E52' },
    ],
  },
  {
    id: 'thai-traditional',
    name: 'Trang phục người Thái',
    recommended_colors: [
      { name_vi: 'Trắng ngà', hex: '#F4EBDD' },
      { name_vi: 'Đen', hex: '#222222' },
    ],
  },
  {
    id: 'red-dao-traditional',
    name: 'Trang phục Dao Đỏ',
    recommended_colors: [
      { name_vi: 'Đỏ', hex: '#BA303A' },
      { name_vi: 'Chàm sẫm', hex: '#1C2330' },
    ],
  },
  {
    id: 'trekking',
    name: 'Trang phục trekking',
    recommended_colors: [
      { name_vi: 'Xanh rêu', hex: '#596245' },
      { name_vi: 'Đen', hex: '#222222' },
    ],
  },
  {
    id: 'ao-tac',
    name: 'Việt phục áo tấc',
    recommended_colors: [
      { name_vi: 'Hồng', hex: '#EE5278' },
      { name_vi: 'Xanh lam', hex: '#006C98' },
    ],
  },
  {
    id: 'tay-traditional',
    name: 'Áo chàm Tày',
    recommended_colors: [
      { name_vi: 'Chàm đậm', hex: '#202B49' },
      { name_vi: 'Đen', hex: '#181A21' },
    ],
  },
  {
    id: 'ede-traditional',
    name: 'Trang phục Ê Đê',
    recommended_colors: [
      { name_vi: 'Chàm sẫm', hex: '#182638' },
      { name_vi: 'Đỏ', hex: '#BE303D' },
    ],
  },
  {
    id: 'co-ba-sai-gon',
    name: 'Cô Ba Sài Gòn',
    recommended_colors: [
      { name_vi: 'Olive', hex: '#777A35' },
      { name_vi: 'Đen', hex: '#202522' },
    ],
  },
  {
    id: 'european-debay',
    name: 'Quý tộc châu Âu',
    recommended_colors: [
      { name_vi: 'Burgundy', hex: '#7A263A' },
      { name_vi: 'Hồng đào', hex: '#E8B8AD' },
    ],
  },
  {
    id: 'breton-navy',
    name: 'Trắng–xanh navy',
    recommended_colors: [
      { name_vi: 'Navy', hex: '#1E3557' },
      { name_vi: 'Trắng ngà', hex: '#F4F0E7' },
    ],
  },
  {
    id: 'vintage',
    name: 'Vintage nâu–kem',
    recommended_colors: [
      { name_vi: 'Nâu', hex: '#79533C' },
      { name_vi: 'Kem', hex: '#E6D3B5' },
    ],
  },
  {
    id: 'linen',
    name: 'Linen trắng–be',
    recommended_colors: [
      { name_vi: 'Trắng ngà', hex: '#F4F0E7' },
      { name_vi: 'Be', hex: '#D2B48C' },
    ],
  },
  {
    id: 'boho',
    name: 'Boho tông cát',
    recommended_colors: [
      { name_vi: 'Be cát', hex: '#D2B48C' },
      { name_vi: 'Cam đất', hex: '#A75B3C' },
    ],
  },
  {
    id: 'tropical',
    name: 'Sơ mi họa tiết nhiệt đới',
    recommended_colors: [
      { name_vi: 'Xanh lá', hex: '#37826B' },
      { name_vi: 'Vàng', hex: '#E9BE4F' },
    ],
  },
  {
    id: 'denim',
    name: 'Denim nhóm',
    recommended_colors: [
      { name_vi: 'Xanh denim', hex: '#497497' },
      { name_vi: 'Trắng ngà', hex: '#F4F0E7' },
    ],
  },
  {
    id: 'pastel-picnic',
    name: 'Picnic pastel',
    recommended_colors: [
      { name_vi: 'Hồng pastel', hex: '#E8B8C5' },
      { name_vi: 'Kem', hex: '#F2E8D5' },
    ],
  },
] as const;

export const outfitById = (id: string) =>
  v13StyleById(id) ??
  ACTIVE_CONCEPT_CATALOG.find((outfit) => outfit.id === id) ??
  LEGACY_OUTFIT_CATALOG.find((outfit) => outfit.id === id);

export function getOutfitReferenceImage(id: string | null | undefined) {
  const current = id ? v13StyleById(id) : undefined;
  if (current) return current.reference_image ? { ...current.reference_image } : null;
  return id && outfitById(id) ? (OUTFIT_ASSETS[id] ?? null) : null;
}

export function outfitCatalogView() {
  return dresscodeV13CatalogView();
}

/** Compatibility for existing callers; trip-name/destination fallbacks are intentionally ignored. */
export function suggestOutfits(
  activities: readonly OutfitActivityContext[],
  fallbackDestination?: string,
) {
  void fallbackDestination;
  return recommendOutfits(activities, 'TRIP').outfits;
}
