import { DRESSCODE_V13_DATA, DRESSCODE_V13_SOURCE_SHA256 } from './dresscode-v13-data';
import { DISABLED_DESTINATIONS } from './dresscode-v13-destinations';
import { DRESSCODE_V13_IMAGE_VERSION, v13StyleReferenceImage } from './dresscode-v13-images';
import type { OutfitReferenceImage } from './outfit-assets';
import type {
  DresscodeV13Dataset,
  DresscodeV13Pair,
  DresscodeV13Style,
} from './dresscode-v13-types';

export { DRESSCODE_V13_DATA, DRESSCODE_V13_SOURCE_SHA256 } from './dresscode-v13-data';
export { DRESSCODE_V13_OUTFIT_IDS } from './dresscode-v13-ids';
export type {
  DresscodeV13Category,
  DresscodeV13Dataset,
  DresscodeV13Destination,
  DresscodeV13DistinctiveSuggestion,
  DresscodeV13Pair,
  DresscodeV13Style,
} from './dresscode-v13-types';

export const DRESSCODE_V13_CATALOG_VERSION = `wolfari-dresscode-v13-${DRESSCODE_V13_SOURCE_SHA256.slice(0, 12)}-${DRESSCODE_V13_IMAGE_VERSION}-catalog7`;

const HIDDEN_STYLE_IDS = new Set([
  'retro_tracksuit_90s',
  'clean_fit',
  ...DRESSCODE_V13_DATA.styles
    .filter((style) => style.id !== 'casual_nang_dong' && /casual/i.test(style.name))
    .map((style) => style.id),
]);

/** These two source IDs already identify different exact names in saved v4 evidence. */
const VERSIONED_IDS: Readonly<Record<string, string>> = Object.freeze({
  normcore: 'v13:normcore',
  nautical_casual: 'v13:nautical_casual',
});

export function v13StylePersistenceId(styleId: string): string {
  return VERSIONED_IDS[styleId] ?? styleId;
}

export type DresscodeV13CatalogItem = {
  id: string;
  style_id: string;
  name: string;
  recommended_colors: { name_vi: string; hex: string }[];
  /** External references retain provenance and their original review status. */
  reference_image: OutfitReferenceImage | null;
  family: string;
  library_group: string;
  recognition: string;
  group_mix: string;
  outfit_examples: string[];
  context: string;
  warning: string;
  auto_recommendation_condition: string;
  catalog_only: boolean;
  image_status: 'REFERENCE_ONLY' | 'PENDING_REVIEW';
  trend_status: 'UNVERIFIED';
  trend_note: string;
};

export type DresscodeV13Mapping = {
  scope: 'Category' | 'Destination';
  scope_id: string;
  scope_name: string;
  style_id: string;
  outfit_id: string;
  order: number;
  /**
   * The three duplicated source mappings have different triggers. Keep every variant
   * for policy evaluation instead of silently letting an unconditional row win.
   */
  variants: readonly DresscodeV13Pair[];
};

function uniqueIds<T>(items: readonly T[], id: (item: T) => string, label: string) {
  const seen = new Set<string>();
  for (const item of items) {
    const value = id(item);
    if (!value || seen.has(value)) throw new Error(`Invalid v13 ${label} ID: ${value}`);
    seen.add(value);
  }
  return seen;
}

export function validateDresscodeV13Dataset(data: DresscodeV13Dataset): void {
  if (data.dataset !== 'wolfari_dresscode_v13' || data.version !== '13.0')
    throw new Error('Invalid v13 dataset version');
  const styleIds = uniqueIds(data.styles, (style) => style.id, 'style');
  const categoryIds = uniqueIds(
    data.category_candidates,
    (category) => category.category,
    'category',
  );
  const destinationIds = uniqueIds(
    data.destination_candidates,
    (destination) => destination.id,
    'destination',
  );
  uniqueIds(data.styles, (style) => v13StylePersistenceId(style.id), 'persisted style');
  const requireStyle = (id: string) => {
    if (!styleIds.has(id)) throw new Error(`Unknown v13 style reference: ${id}`);
  };
  for (const style of data.styles) {
    if (
      !style.name.trim() ||
      !Number.isInteger(style.priority) ||
      style.priority < 1 ||
      style.priority > 5
    )
      throw new Error(`Invalid v13 style: ${style.id}`);
  }
  for (const category of data.category_candidates) category.candidates.forEach(requireStyle);
  for (const destination of data.destination_candidates) {
    if (!categoryIds.has(destination.category))
      throw new Error(`Unknown v13 destination category: ${destination.id}`);
    destination.style_candidates.forEach(requireStyle);
    destination.distinctive_ids.forEach(requireStyle);
  }
  for (const pair of data.recommendation_pairs) {
    requireStyle(pair.style_id);
    if (
      !Number.isInteger(pair.order) ||
      pair.order < 1 ||
      (pair.scope !== 'Category' && pair.scope !== 'Điểm đến') ||
      !(pair.scope === 'Category' ? categoryIds : destinationIds).has(pair.scope_id)
    )
      throw new Error(`Invalid v13 recommendation mapping: ${pair.scope_id}/${pair.style_id}`);
  }
  for (const suggestion of data.destination_specific_suggestions) {
    requireStyle(suggestion.style_id);
    if (!categoryIds.has(suggestion.category))
      throw new Error(`Unknown v13 distinctive category: ${suggestion.category}`);
  }
}

validateDresscodeV13Dataset(DRESSCODE_V13_DATA);

export const DRESSCODE_V13_CATEGORY_BY_ID = new Map(
  DRESSCODE_V13_DATA.category_candidates.map((category) => [category.category, category]),
);
// Keep these styles available for manual selection without promoting them by destination.
export const EXCLUDED_DESTINATION_STYLES = new Set(['coquette_lang_man', 'cottagecore_dong_que']);
export const DRESSCODE_V13_DESTINATION_BY_ID = new Map(
  DRESSCODE_V13_DATA.destination_candidates
    .filter((destination) => !DISABLED_DESTINATIONS.some((id) => id === destination.id))
    .map((destination) => [
      destination.id,
      {
        ...destination,
        distinctive_ids: destination.distinctive_ids.filter(
          (id) => !EXCLUDED_DESTINATION_STYLES.has(id),
        ),
      },
    ]),
);

const sourceStyles = new Map(DRESSCODE_V13_DATA.styles.map((style) => [style.id, style]));
const mappedStyleIds = new Set(
  DRESSCODE_V13_DATA.recommendation_pairs.map((pair) => pair.style_id),
);

export function v13SourceStyleById(id: string): DresscodeV13Style | undefined {
  return sourceStyles.get(id);
}

const sourceCatalogStyles: readonly DresscodeV13CatalogItem[] = DRESSCODE_V13_DATA.styles.map(
  (style) => ({
    id: v13StylePersistenceId(style.id),
    style_id: style.id,
    name: style.id === 'casual_nang_dong' ? 'Casual' : style.name,
    // v13 explicitly keeps colors independent; no palette is inferred from a style's name.
    recommended_colors: [],
    reference_image: v13StyleReferenceImage(style.id),
    family: style.family,
    library_group: style.kind,
    recognition: style.recognition,
    group_mix: style.group_mix,
    outfit_examples: [style.lookA, style.lookB].filter(Boolean),
    context: style.context,
    warning: style.warning,
    auto_recommendation_condition: style.eligible,
    catalog_only: !mappedStyleIds.has(style.id),
    image_status: v13StyleReferenceImage(style.id) ? 'REFERENCE_ONLY' : 'PENDING_REVIEW',
    // A source URL or a 2026 label alone does not establish a verified live trend.
    trend_status: 'UNVERIFIED',
    trend_note: style.trend_note,
  }),
);

// User additions extend the library without rewriting the imported editorial snapshot.
const allStyles: readonly DresscodeV13CatalogItem[] = [
  ...sourceCatalogStyles.slice(0, 5),
  {
    id: 'do_bo_nhiet_doi',
    style_id: 'do_bo_nhiet_doi',
    name: 'Đồ bộ nhiệt đới',
    recommended_colors: [],
    reference_image: {
      url: 'https://dongphucphuongthao.vn/wp-content/uploads/2024/01/ao-nhom-tao-su-thoai-mai.jpg',
      source_url:
        'https://dongphucphuongthao.vn/wp-content/uploads/2024/01/ao-nhom-tao-su-thoai-mai.jpg',
      attribution: 'Đồng phục Phương Thảo',
      usage_status: 'REFERENCE_ONLY',
      review_status: 'source_supplied_pending_review',
      license_url: null,
      review_notes: 'Ảnh tham khảo cho Đồ bộ nhiệt đới do người dùng cung cấp.',
    },
    family: 'Group Beach',
    library_group: 'Theo hoạt động',
    recognition: 'Trang phục có họa tiết hoa, lá nhiệt đới đồng điệu cho cả nhóm.',
    group_mix: 'Thống nhất họa tiết nhiệt đới; mỗi thành viên chọn bộ áo/quần hoặc váy phù hợp.',
    outfit_examples: [
      'Sơ mi họa tiết nhiệt đới + quần short đồng bộ + sandal.',
      'Váy hoặc bộ áo/quần cùng họa tiết nhiệt đới của nhóm.',
    ],
    context: 'Đi biển, nghỉ dưỡng, chụp ảnh và sinh hoạt nhóm.',
    warning: '',
    auto_recommendation_condition: 'Chọn theo nhu cầu và sở thích của nhóm.',
    catalog_only: true,
    image_status: 'REFERENCE_ONLY',
    trend_status: 'UNVERIFIED',
    trend_note: '',
  },
  ...sourceCatalogStyles.slice(5),
];

export const DRESSCODE_V13_STYLES: readonly DresscodeV13CatalogItem[] = allStyles.filter(
  (style) => !HIDDEN_STYLE_IDS.has(style.style_id),
);

// Retired concepts remain readable in previously saved dresscodes.
const persistedStyles = new Map(allStyles.map((style) => [style.id, style]));

/** Lookup accepts only persisted IDs so old `normcore` references retain their v4 name. */
export function v13StyleById(id: string): DresscodeV13CatalogItem | undefined {
  return persistedStyles.get(id);
}

export function dresscodeV13CatalogView(): DresscodeV13CatalogItem[] {
  return DRESSCODE_V13_STYLES.map((style) => ({
    ...style,
    recommended_colors: style.recommended_colors.map((color) => ({ ...color })),
    reference_image: style.reference_image ? { ...style.reference_image } : null,
    outfit_examples: [...style.outfit_examples],
  }));
}

const mappingGroups = new Map<string, DresscodeV13Mapping>();
for (const pair of DRESSCODE_V13_DATA.recommendation_pairs) {
  if (HIDDEN_STYLE_IDS.has(pair.style_id)) continue;
  const scope = pair.scope === 'Category' ? 'Category' : 'Destination';
  const key = JSON.stringify([scope, pair.scope_id, pair.style_id]);
  const prior = mappingGroups.get(key);
  if (prior) {
    mappingGroups.set(key, {
      ...prior,
      order: Math.min(prior.order, pair.order),
      variants: [...prior.variants, { ...pair }],
    });
  } else {
    mappingGroups.set(key, {
      scope,
      scope_id: pair.scope_id,
      scope_name: pair.scope_name,
      style_id: pair.style_id,
      outfit_id: v13StylePersistenceId(pair.style_id),
      order: pair.order,
      variants: [{ ...pair }],
    });
  }
}

export const DRESSCODE_V13_MAPPINGS: readonly DresscodeV13Mapping[] = [...mappingGroups.values()];
