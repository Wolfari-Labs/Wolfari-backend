import { isPoiCategory, type PoiCategory } from './poi-taxonomy';

/** Two places farther apart than this need separate forecasts; used only to group places. */
export const SAME_AREA_KM = 50;
const STAY_TYPES = new Set(['STAY', 'HOTEL', 'ACCOMMODATION']);
const MAX_DAYS = 366;

export interface AnchorActivity {
  id: string;
  activity_type: string;
  selected_location_id: string | null;
  /** Epoch milliseconds. */
  starts_at: number | null;
  ends_at: number | null;
  scheduled_date: string | null;
  position: number;
}
export interface AnchorLocation {
  id: string;
  latitude: number | null;
  longitude: number | null;
  category: string | null;
}
export interface DayAnchor {
  plan_date: string;
  /** ACTIVITY: a stop that day. STAY: lodging that covers the day. DESTINATION: the only area of the trip. */
  source: 'ACTIVITY' | 'STAY' | 'DESTINATION' | null;
  selected_location_id: string | null;
  activity_id: string | null;
  /** The last stop, when the day ends in another area than it starts. */
  arrival_location_id: string | null;
  missing_reason: 'NO_ACTIVITY' | 'LOCATION_MISSING' | null;
}
type Point = { latitude: number; longitude: number };

/** Great-circle distance. Never a travel distance or time: only for ordering and grouping. */
export function straightLineKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Taxonomy code of a saved place from its provider categories: `beach` (Wolfari) or
 * `catering.restaurant` (Geoapify). Null when nothing matches or the categories disagree.
 */
export function savedPlaceCategory(categories: unknown): PoiCategory | null {
  if (!Array.isArray(categories)) return null;
  const paths = categories
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim().toLowerCase());
  const found = new Set<PoiCategory>();
  for (const path of paths) {
    // A parent such as `entertainment` adds nothing next to `entertainment.museum`.
    if (paths.some((other) => other.startsWith(path + '.'))) continue;
    const code = path.split('.').reverse().find(isPoiCategory);
    if (code && code !== 'other') found.add(code);
  }
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * Timed stops in time order, each stop without a time where the traveller put it: before the first
 * stop that has a later position.
 */
function dayOrder<T extends { activity: AnchorActivity }>(visits: readonly T[]): T[] {
  const position = (a: T, b: T) => a.activity.position - b.activity.position;
  const out = visits
    .filter((visit) => visit.activity.starts_at !== null)
    .sort((a, b) => a.activity.starts_at! - b.activity.starts_at! || position(a, b));
  for (const visit of visits.filter(({ activity }) => activity.starts_at === null).sort(position)) {
    const later = out.findIndex((other) => position(other, visit) > 0);
    out.splice(later < 0 ? out.length : later, 0, visit);
  }
  return out;
}

/**
 * The place that stands for each trip day, and why. A day whose activities have no place stays
 * empty: borrowing another day's place would show the weather of the wrong city.
 */
export function dayAnchors(input: {
  timezone: string;
  /** Epoch milliseconds, half-open [starts_at, ends_at). */
  starts_at: number;
  ends_at: number;
  activities: readonly AnchorActivity[];
  locations: readonly AnchorLocation[];
}): DayAnchor[] {
  const calendar = new Intl.DateTimeFormat('en-CA', {
    timeZone: input.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const located = new Map<string, Point & { category: string | null }>();
  for (const { id, latitude, longitude, category } of input.locations)
    if (latitude !== null && longitude !== null) located.set(id, { latitude, longitude, category });
  const place = (activity: AnchorActivity) =>
    activity.selected_location_id === null ? undefined : located.get(activity.selected_location_id);

  const visits = input.activities
    .map((activity) => {
      const first =
        activity.starts_at === null ? activity.scheduled_date : calendar.format(activity.starts_at);
      const last =
        activity.starts_at !== null &&
        activity.ends_at !== null &&
        activity.ends_at > activity.starts_at
          ? calendar.format(activity.ends_at - 1)
          : first;
      return { activity, first, last, point: place(activity) };
    })
    .sort(
      (a, b) =>
        (a.activity.starts_at ?? 0) - (b.activity.starts_at ?? 0) ||
        a.activity.position - b.activity.position,
    );
  const byDay = new Map<string, typeof visits>();
  for (const visit of visits) {
    if (!visit.first) continue;
    const day = byDay.get(visit.first);
    if (day) day.push(visit);
    else byDay.set(visit.first, [visit]);
  }
  const stays = visits.filter(
    ({ activity, first, last, point }) =>
      point &&
      first !== last &&
      (STAY_TYPES.has(activity.activity_type.trim().toUpperCase()) ||
        point.category === 'accommodation'),
  );
  const [main] = located.entries();
  // Only when everything the group has recorded is known to be in one area.
  const destination =
    main &&
    located.size === input.locations.length &&
    visits.every((visit) => visit.point) &&
    [...located.values()].every((point) => straightLineKm(main[1], point) <= SAME_AREA_KM)
      ? main[0]
      : null;

  const anchors: DayAnchor[] = [];
  const last = calendar.format(Math.max(input.starts_at, input.ends_at - 1));
  for (
    let day = Date.parse(calendar.format(input.starts_at) + 'T12:00:00Z');
    day <= Date.parse(last + 'T12:00:00Z') && anchors.length < MAX_DAYS;
    day += 86_400_000
  ) {
    const plan_date = new Date(day).toISOString().slice(0, 10);
    const today = dayOrder(byDay.get(plan_date) ?? []);
    const stops = today.filter((visit) => visit.point);
    const stay = stays.find((visit) => visit.first! < plan_date && plan_date <= visit.last!);
    const chosen = stops[0] ?? stay;
    const final = stops.at(-1);
    const source = stops.length
      ? 'ACTIVITY'
      : stay
        ? 'STAY'
        : destination && !today.length
          ? 'DESTINATION'
          : null;
    anchors.push({
      plan_date,
      source,
      selected_location_id:
        chosen?.activity.selected_location_id ?? (source === 'DESTINATION' ? destination : null),
      activity_id: chosen?.activity.id ?? null,
      arrival_location_id:
        final && straightLineKm(stops[0]!.point!, final.point!) > SAME_AREA_KM
          ? final.activity.selected_location_id
          : null,
      missing_reason: source ? null : today.length ? 'LOCATION_MISSING' : 'NO_ACTIVITY',
    });
  }
  return anchors;
}
