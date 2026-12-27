import type { EngineVisit } from './engine-types';
import type { Meal, PlanningProfile, PreferredTime } from './planner-contract';

/**
 * When people like to visit a kind of place. These are defaults for places without a reviewed
 * profile: they steer the order of a day and never reject a visit.
 */
const at = (from: string, to: string): PreferredTime => ({
  start_minute: clock(from),
  end_minute: clock(to),
});
const clock = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

const byCategory: Readonly<Record<string, readonly PreferredTime[]>> = {
  beach: [at('05:30', '08:30'), at('15:30', '18:30')],
  viewpoint: [at('07:00', '10:30'), at('15:00', '18:00')],
  temple: [at('07:00', '10:30'), at('14:30', '17:30')],
  nature_area: [at('07:00', '11:00'), at('14:30', '17:30')],
  waterfall: [at('07:30', '11:30'), at('14:00', '16:30')],
  trailhead: [at('06:00', '11:00')],
  bar_nightlife: [at('19:30', '23:30')],
  cafe: [at('08:30', '11:00'), at('14:00', '17:00')],
  walking_street: [at('18:00', '22:30')],
  food_street: [at('17:30', '22:00')],
  old_quarter: [at('15:00', '21:30')],
};
const night = /(?<!\p{L})(?:chợ đêm|night market)(?!\p{L})/u;
const breakfast =
  /(?<!\p{L})(?:phở|bún|bánh mì|mì quảng|xôi|cháo|bánh cuốn|bánh canh|hủ tiếu)(?!\p{L})/u;

export interface Habits {
  outOfSeason: boolean;
  priority: PlanningProfile['priority'];
  preferred: readonly PreferredTime[];
  meals: readonly Meal[];
  /** Only worth a visit at a meal time. A bar on the restaurant list has no meals in its profile. */
  isMeal: boolean;
  area: string | null;
  /** True when a person who knows the place wrote the preferred times down. */
  reviewed: boolean;
}

export function placeHabits({ profile, taxonomy, name }: EngineVisit, month: number): Habits {
  const text = name?.normalize('NFC').toLowerCase() ?? '';
  const usual = night.test(text) ? [at('18:00', '22:30')] : (byCategory[taxonomy] ?? []);
  const isRestaurant = taxonomy === 'restaurant';
  const meals: Meal[] = breakfast.test(text)
    ? ['BREAKFAST', 'LUNCH', 'DINNER']
    : ['LUNCH', 'DINNER'];
  const outOfSeason = Boolean(profile?.season?.length && !profile.season.includes(month));
  return {
    outOfSeason,
    // Out of season a place only fills time that nothing better needs.
    priority: outOfSeason ? 1 : (profile?.priority ?? 3),
    preferred: profile?.preferred.length ? profile.preferred : usual,
    meals: profile ? profile.meals : isRestaurant ? meals : [],
    isMeal: isRestaurant && (!profile || profile.meals.length > 0),
    area: profile?.area ?? null,
    reviewed: Boolean(profile?.preferred.length),
  };
}
