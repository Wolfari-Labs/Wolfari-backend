import { savedPlaceCategory, type PoiCategory } from '@wolfari/common';

/** Activity types that move or lodge the group. The planner works around them. */
export const LOGISTICS_TYPES: ReadonlySet<string> = new Set([
  'STAY',
  'HOTEL',
  'ACCOMMODATION',
  'CHECK_IN',
  'CHECK_OUT',
  'FLIGHT',
  'TRANSPORT',
  'TRANSFER',
  'TRANSIT',
  'TRAVEL',
]);
export const LOGISTICS_PLACES: ReadonlySet<string> = new Set<PoiCategory>([
  'accommodation',
  'transport_hub',
]);

/** Only types that the packing and dress-code rules or the clients already read. */
const byCategory: Partial<Record<PoiCategory, string>> = {
  beach: 'BEACH',
  water_park: 'SWIMMING',
  temple: 'TEMPLE',
  museum: 'SIGHTSEEING',
  historic: 'SIGHTSEEING',
  attraction: 'SIGHTSEEING',
  viewpoint: 'SIGHTSEEING',
  gallery: 'SIGHTSEEING',
  zoo: 'SIGHTSEEING',
  old_quarter: 'SIGHTSEEING',
  craft_village: 'SIGHTSEEING',
  market: 'SIGHTSEEING',
  bridge: 'SIGHTSEEING',
  walking_street: 'WALKING',
  trailhead: 'HIKING',
  park: 'OUTDOOR',
  nature_area: 'OUTDOOR',
  cave: 'OUTDOOR',
  waterfall: 'OUTDOOR',
  campground: 'OUTDOOR',
  theme_park: 'ENTERTAINMENT',
  playground: 'ENTERTAINMENT',
  performance_venue: 'ENTERTAINMENT',
  entertainment: 'ENTERTAINMENT',
  bar_nightlife: 'ENTERTAINMENT',
  restaurant: 'FOOD',
  cafe: 'FOOD',
  food_street: 'FOOD',
  shopping: 'SHOPPING',
  accommodation: 'STAY',
  transport_hub: 'TRANSPORT',
};
// The catalogue files famous churches under heritage or worship; the dress rules name them.
const CHURCH =
  /(?<!\p{L})(?:nhà thờ|giáo xứ|vương cung thánh đường|church|cathedral|basilica)(?!\p{L})/iu;
const WORSHIP: ReadonlySet<string> = new Set<PoiCategory>(['temple', 'historic', 'attraction']);

const MEAL_TITLE =
  /^(?:đi\s+)?(?:(?:ăn|bữa)\s+(?:sáng|trưa|tối|khuya)|breakfast|brunch|lunch|dinner)(?!\p{L})/iu;
/**
 * What the planner should take a saved activity for. "Ăn trưa" typed by hand keeps the default type
 * of the form, and its place can be a beach, so the title is the only sign that it is a meal.
 */
export const plannedType = (title: string, type: string): string =>
  MEAL_TITLE.test(title.normalize('NFC').trim()) ? 'MEAL' : type;

/** The type a new activity gets from its place, so that packing and dress advice fit it. */
export function activityTypeFor(place: { name: string; category?: string | null }): string {
  const category = savedPlaceCategory([place.category]);
  if (!category) return 'OTHER';
  if (WORSHIP.has(category) && CHURCH.test(place.name.normalize('NFC'))) return 'CHURCH';
  return byCategory[category] ?? 'OTHER';
}
