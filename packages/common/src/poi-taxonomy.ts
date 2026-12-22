/** Wolfari POI taxonomy (MAP-POI §8): stable code → Vietnamese label. */
export const POI_CATEGORY_LABELS = Object.freeze({
  museum: 'Bảo tàng',
  historic: 'Di tích',
  attraction: 'Điểm tham quan',
  viewpoint: 'Điểm ngắm cảnh',
  park: 'Công viên',
  beach: 'Bãi biển',
  temple: 'Đền, chùa và nơi thờ tự',
  gallery: 'Phòng trưng bày',
  zoo: 'Vườn thú và thủy cung',
  theme_park: 'Khu vui chơi lớn',
  old_quarter: 'Phố cổ và khu di sản đô thị',
  craft_village: 'Làng nghề',
  market: 'Chợ',
  nature_area: 'Khu thiên nhiên',
  performance_venue: 'Điểm biểu diễn văn hóa',
  restaurant: 'Nhà hàng',
  cafe: 'Cà phê',
  food_street: 'Khu ẩm thực',
  water_park: 'Công viên nước',
  playground: 'Sân chơi',
  walking_street: 'Phố đi bộ và đường dạo',
  bridge: 'Cầu tham quan',
  cave: 'Hang động',
  waterfall: 'Thác nước',
  campground: 'Khu cắm trại',
  trailhead: 'Điểm bắt đầu đường mòn',
  // POI-OVERTURE (additive): broad codes for the nationwide Overture tier.
  accommodation: 'Lưu trú',
  bar_nightlife: 'Bar và giải trí đêm',
  shopping: 'Mua sắm',
  entertainment: 'Giải trí',
  sports_recreation: 'Thể thao và vận động',
  wellness: 'Spa, massage và chăm sóc',
  transport_hub: 'Sân bay, ga, bến xe, bến tàu',
  traveler_service: 'Tiện ích cho khách',
  other: 'Khác',
} as const);
export type PoiCategory = keyof typeof POI_CATEGORY_LABELS;
export const POI_CATEGORIES = Object.freeze(Object.keys(POI_CATEGORY_LABELS) as PoiCategory[]);

/** Activity types a POI may suggest for a Plan activity. Clients show unknown values as "Khác". */
export const POI_ACTIVITY_TYPES = Object.freeze([
  'SIGHTSEEING',
  'BEACH',
  'TEMPLE',
  'CHURCH',
  'MUSEUM',
  'SHOPPING',
  'FOOD',
  'WALKING',
  'ENTERTAINMENT',
  'SHOW',
  'CULTURE',
  'OUTDOOR',
] as const);
export type PoiActivityType = (typeof POI_ACTIVITY_TYPES)[number];

/** The 23 MAP-POI sightseeing codes (fixed list: new codes never join tourism implicitly). */
const TOURISM: readonly PoiCategory[] = [
  'museum',
  'historic',
  'attraction',
  'viewpoint',
  'park',
  'beach',
  'temple',
  'gallery',
  'zoo',
  'theme_park',
  'old_quarter',
  'craft_village',
  'market',
  'nature_area',
  'performance_venue',
  'water_park',
  'playground',
  'walking_street',
  'bridge',
  'cave',
  'waterfall',
  'campground',
  'trailhead',
];
/** Public search `category` (Places API) → POI taxonomy codes searched in the Wolfari catalogue. */
export const POI_SEARCH_CATEGORIES = Object.freeze({
  tourism: Object.freeze([...TOURISM]),
  restaurant: Object.freeze(['restaurant', 'food_street'] as PoiCategory[]),
  cafe: Object.freeze(['cafe'] as PoiCategory[]),
  accommodation: Object.freeze(['accommodation'] as PoiCategory[]),
  nightlife: Object.freeze(['bar_nightlife'] as PoiCategory[]),
  shopping: Object.freeze(['shopping'] as PoiCategory[]),
  entertainment: Object.freeze(['entertainment', 'sports_recreation'] as PoiCategory[]),
  wellness: Object.freeze(['wellness'] as PoiCategory[]),
  transport: Object.freeze(['transport_hub'] as PoiCategory[]),
  services: Object.freeze(['traveler_service'] as PoiCategory[]),
  other: Object.freeze(['other'] as PoiCategory[]),
} satisfies Record<string, readonly PoiCategory[]>);
export type PlaceSearchCategory = keyof typeof POI_SEARCH_CATEGORIES;
export const PLACE_SEARCH_CATEGORIES = Object.freeze(
  Object.keys(POI_SEARCH_CATEGORIES) as PlaceSearchCategory[],
);
/** Groups searched when the client sends no `category`. */
export const DEFAULT_PLACE_SEARCH_CATEGORIES: readonly PlaceSearchCategory[] = Object.freeze([
  'tourism',
  'restaurant',
  'cafe',
  'accommodation',
]);

/** Search group of a taxonomy code; every code belongs to exactly one group. */
export function poiCategoryGroup(code: string): PlaceSearchCategory | null {
  for (const group of PLACE_SEARCH_CATEGORIES)
    if ((POI_SEARCH_CATEGORIES[group] as readonly string[]).includes(code)) return group;
  return null;
}

export function isPoiCategory(code: unknown): code is PoiCategory {
  return typeof code === 'string' && Object.hasOwn(POI_CATEGORY_LABELS, code);
}
export function poiCategoryLabel(code: string): string {
  return isPoiCategory(code) ? POI_CATEGORY_LABELS[code] : '';
}

/**
 * Words that say what kind of place a name refers to ("Hồ Tây", "Han Market"), with the taxonomy
 * codes where the catalogue files such places. Search uses them to rank the right kind first and
 * to tell a bare type ("bảo tàng") from a proper name; they never hide a result.
 */
export const POI_TYPE_WORDS: readonly (readonly [words: readonly string[], codes: readonly PoiCategory[]])[] =
  Object.freeze([
    [['sân bay', 'cảng hàng không', 'nhà ga', 'ga', 'bến xe', 'bến tàu', 'bến cảng', 'airport',
      'railway station', 'bus station'], ['transport_hub']],
    [['chợ đêm', 'chợ nổi', 'chợ', 'night market', 'market'], ['market', 'shopping']],
    [['bảo tàng', 'museum'], ['museum', 'gallery']],
    [['chùa', 'đền', 'miếu', 'đình', 'nhà thờ', 'thánh đường', 'thiền viện', 'pagoda', 'temple',
      'church', 'cathedral'], ['temple', 'historic']],
    [['di tích', 'lăng', 'thành cổ', 'địa đạo', 'cột cờ', 'tháp', 'tượng đài', 'dinh', 'citadel'],
      ['historic', 'attraction', 'museum']],
    [['phố cổ', 'ancient town', 'old quarter'], ['old_quarter', 'historic', 'attraction']],
    [['phố đi bộ', 'walking street'], ['walking_street', 'attraction', 'historic']],
    [['cầu', 'bridge'], ['bridge', 'attraction', 'historic']],
    [['bãi biển', 'bãi tắm', 'biển', 'beach'], ['beach', 'nature_area']],
    [['thác', 'waterfall'], ['waterfall', 'nature_area']],
    [['hang', 'động', 'cave'], ['cave', 'nature_area']],
    [['hồ', 'vịnh', 'núi', 'đảo', 'suối', 'sông', 'rừng', 'đèo', 'vườn quốc gia', 'lake', 'bay',
      'mountain', 'island', 'national park'], ['nature_area', 'viewpoint', 'beach', 'park', 'attraction']],
    [['công viên', 'park'], ['park', 'nature_area', 'theme_park', 'water_park']],
    [['nhà hát', 'theatre', 'theater', 'opera house'], ['performance_venue', 'attraction']],
    [['làng nghề', 'làng gốm'], ['craft_village']],
    [['nhà hàng', 'quán ăn', 'bún', 'cơm', 'bánh mì', 'bánh tôm', 'hải sản',
      'restaurant'], ['restaurant', 'food_street']],
    [['cà phê', 'cafe', 'coffee', 'trà sữa'], ['cafe']],
    [['khách sạn', 'nhà nghỉ', 'homestay', 'hotel', 'hostel', 'resort', 'villa'], ['accommodation']],
    [['bar', 'pub', 'karaoke'], ['bar_nightlife']],
    [['siêu thị', 'trung tâm thương mại', 'cửa hàng', 'shop', 'mall', 'plaza', 'mart'], ['shopping']],
    [['spa', 'massage'], ['wellness']],
    [['atm', 'bệnh viện', 'nhà thuốc', 'taxi', 'hospital', 'pharmacy'], ['traveler_service']],
  ]);
/** Sights and transport hubs: what a bare proper name most likely means when every group is searched. */
export const POI_LANDMARK_CATEGORIES: readonly PoiCategory[] = Object.freeze([
  ...TOURISM, 'transport_hub',
]);
