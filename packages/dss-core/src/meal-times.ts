import type { Meal, PlannedBreak } from './planner-contract';

const clock = (value: string) => (Number(value.slice(0, 2)) * 60 + Number(value.slice(3))) * 60000;
const range = (from: string, to: string) => ({ from: clock(from), to: clock(to) });

/** When a meal may start, as time since local midnight. A snack fits between the main meals. */
const START: Readonly<Record<Meal, readonly { from: number; to: number }[]>> = {
  BREAKFAST: [range('06:00', '09:30')],
  LUNCH: [range('11:00', '13:00')],
  DINNER: [range('17:30', '20:00')],
  SNACK: [range('09:30', '11:00'), range('14:00', '17:00'), range('20:00', '22:30')],
};
/** Time of day a main meal belongs to. A long visit across it leaves room to eat on the way. */
const SPAN = { LUNCH: range('11:00', '13:30'), DINNER: range('17:30', '20:30') } as const;
const BREAK_START = { LUNCH: range('11:00', '12:30'), DINNER: range('17:30', '20:00') } as const;

export type MainMeal = PlannedBreak['kind'];
export const MAIN_MEALS: readonly MainMeal[] = ['LUNCH', 'DINNER'];
export const MEAL_BIT: Readonly<Record<Meal, number>> = {
  BREAKFAST: 1,
  LUNCH: 2,
  DINNER: 4,
  SNACK: 0,
};
export const BREAK_MS = 3600000;
/** From the start of one meal to the start of the next. */
export const MEAL_SPACING_MS = 150 * 60000;

/** The meal a visit starting then would be, or null when nobody eats at that time. */
export function mealAt(meals: readonly Meal[], sinceMidnight: number): Meal | null {
  return (
    meals.find((meal) =>
      START[meal].some(({ from, to }) => from <= sinceMidnight && sinceMidnight <= to),
    ) ?? null
  );
}
/** The meal somebody planned at this time of day. */
export function mealPlannedAt(sinceMidnight: number): Meal {
  if (sinceMidnight < clock('10:00')) return 'BREAKFAST';
  if (sinceMidnight < clock('14:30')) return 'LUNCH';
  return sinceMidnight >= clock('17:00') && sinceMidnight < clock('21:30') ? 'DINNER' : 'SNACK';
}
export const mealStarts = (meals: readonly Meal[]) =>
  meals.flatMap((meal) => START[meal].map(({ from }) => from)).sort((a, b) => a - b);

/** When most people sit down, used to move a break within the time that is free anyway. */
export const USUAL_BREAK = { LUNCH: clock('11:30'), DINNER: clock('18:30') } as const;
export function breakStart(kind: MainMeal, sinceMidnight: number): number | null {
  const { from, to } = BREAK_START[kind];
  const start = Math.max(sinceMidnight, from);
  return start <= to ? start : null;
}
/** Main meals whose time a visit covers for at least `atLeast` ms. */
export function mealsCovered(start: number, end: number, atLeast: number): number {
  let bits = 0;
  for (const kind of MAIN_MEALS)
    if (Math.min(end, SPAN[kind].to) - Math.max(start, SPAN[kind].from) >= atLeast)
      bits |= MEAL_BIT[kind];
  return bits;
}
/** Main meals that the hours from `first` to `last` call for and `eaten` does not include. */
export function mealsMissed(first: number, last: number, eaten: number): readonly MainMeal[] {
  return MAIN_MEALS.filter(
    (kind) =>
      !(eaten & MEAL_BIT[kind]) &&
      (kind === 'LUNCH'
        ? first < clock('11:30') && last > clock('13:00')
        : first < clock('15:00') && last > clock('19:00')),
  );
}
