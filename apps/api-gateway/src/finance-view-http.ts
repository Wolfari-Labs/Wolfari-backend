import { responseRecord, uuid } from './trip-http';

/** Viewer state is optional on the wire: a missing field means "not evaluated", never "nothing". */
const code = (value: unknown) => {
  if (typeof value !== 'string' || !/^[A-Z][A-Z_]{0,63}$/.test(value))
    throw new Error('Invalid Finance code');
  return value;
};
export const optionalCode = (value: unknown) => (value == null ? null : code(value));
export const optionalId = (value: unknown) => {
  if (value == null) return null;
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Invalid Finance ID');
  return value.toLowerCase();
};
export const nonNegativeMoney = (value: unknown) => {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value))
    throw new Error('Invalid Finance amount');
  return value;
};
/** proto3 leaves 0 off the wire. */
export const countValue = (value: unknown) => {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    throw new Error('Invalid Finance count');
  return value;
};
export const codes = (value: unknown) => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid Finance codes');
  return value.map(code);
};
export const availableActions = (value: unknown) =>
  value == null ? {} : { available_actions: codes(responseRecord(value).items) };
