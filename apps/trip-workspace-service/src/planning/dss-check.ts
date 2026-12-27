/** Travel's answer is checked field by field before Trip stores or applies it. */
export function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid Travel route-order proposal');
}
export const isList = (value: unknown): value is unknown[] => Array.isArray(value);
export const nonempty = (v: unknown): v is string => typeof v === 'string' && Boolean(v.trim());
export function fields(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
export const amount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;
export const wholeAmount = (v: unknown): v is number => amount(v) && Number.isInteger(v);
