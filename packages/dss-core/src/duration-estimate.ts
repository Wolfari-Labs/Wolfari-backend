/**
 * Typical visit lengths in minutes. They are planning defaults, not facts about a place: an existing
 * interval, the traveller's own value, a saved value or a POI value always comes first.
 *
 * v2 keeps every v1 value and adds the outdoor and performance categories.
 */
export const DURATION_POLICY_VERSION = 'dss-duration-v2';
/** Versions a proposal may carry, so that Trip accepts Travel instances of either release. */
export const DURATION_POLICY_VERSIONS: readonly string[] = ['dss-duration-v1', DURATION_POLICY_VERSION];

const byCategory: Readonly<Record<string, number>> = Object.freeze({
  museum: 90,
  historic: 60,
  gallery: 45,
  temple: 45,
  viewpoint: 30,
  bridge: 20,
  market: 60,
  restaurant: 60,
  cafe: 45,
  shopping: 60,
  park: 60,
  beach: 90,
  old_quarter: 90,
  craft_village: 90,
  zoo: 120,
  theme_park: 180,
  water_park: 180,
  playground: 45,
  walking_street: 60,
  food_street: 60,
  attraction: 60,
  bar_nightlife: 90,
  entertainment: 90,
  sports_recreation: 60,
  wellness: 60,
  nature_area: 90,
  cave: 90,
  waterfall: 60,
  trailhead: 120,
  campground: 120,
  performance_venue: 90,
});

/** These categories mix places of very different size, so the name refines the value. */
const mixed: ReadonlySet<string> = new Set(['nature_area', 'performance_venue', 'trailhead']);
const word = (pattern: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'u');
/** First match wins. */
const byName: readonly (readonly [RegExp, number])[] = [
  [word('vườn quốc gia|national ?park|khu bảo tồn|geopark'), 240],
  [/^(?:cầu|cảng|bến|tượng|quảng trường)(?!\p{L})|(?<!\p{L})(?:bridge|harbou?r|port|square)$/u, 30],
  [word('đèo|hải vân quan|cổng trời|pass'), 30],
  [word('nước nóng|khoáng nóng|hot springs?'), 120],
  [/^(?:phố|đường|chợ)(?!\p{L})/u, 60],
  [/^(?:bán đảo|đảo|quần đảo|cù lao|xã đảo)(?!\p{L})|(?<!\p{L})(?:island|peninsula)$/u, 180],
  [word('ngũ hành sơn|marble mountains?'), 120],
  [/^(?:hồ|ven hồ|bờ hồ|bờ sông|sông|kênh|rạch)(?!\p{L})|(?<!\p{L})(?:lake|river)(?!\p{L})/u, 45],
  [/^(?:núi|đỉnh|dãy núi)(?!\p{L})|(?<!\p{L})(?:mountain|fansipan|fanxipan|phăng xi păng|lang ?bian|langbiang)(?!\p{L})/u, 180],
];

/** Estimated minutes, or null for categories that are not sights to visit. */
export function estimateDuration(category: string, name?: string | null): number | null {
  if (!Object.hasOwn(byCategory, category)) return null;
  const text = name && mixed.has(category) ? name.normalize('NFC').trim().toLowerCase() : '';
  return (text && byName.find(([pattern]) => pattern.test(text))?.[1]) || byCategory[category]!;
}
