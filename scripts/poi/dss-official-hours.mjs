// Exceptions apply to a single civil date in the venue timezone. Unknown calendars
// and overnight special dates need stronger source semantics and stay unresolved.
export const officialParserVersion = 'dss-official-hours-v2';

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function dayNumber(text) {
  if (typeof text !== 'string' || !datePattern.test(text)) return null;
  const ms = Date.parse(text + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text
    ? ms / 86400000
    : null;
}
function minute(text, closing) {
  if (typeof text !== 'string' || !/^\d\d:\d\d$/.test(text)) return null;
  const [hour, min] = text.split(':').map(Number);
  if (min >= 60 || hour > 24 || (hour === 24 && (!closing || min !== 0))) return null;
  return 60 * hour + min;
}

export function datedExceptions(specs) {
  if (!specs) return [];
  const perDay = new Map();
  const list = Array.isArray(specs) ? specs : [specs];
  for (const spec of list) {
    const first = dayNumber(spec?.validFrom);
    const last = dayNumber(spec?.validThrough);
    const start = minute(spec?.opens, false);
    const end = minute(spec?.closes, true);
    if (
      first === null ||
      last === null ||
      last < first ||
      last - first > 366 ||
      spec.dayOfWeek ||
      start === null ||
      end === null ||
      (end <= start && !(start === 0 && end === 0))
    )
      return null;
    for (let day = first; day <= last; day++) {
      const date = new Date(day * 86400000).toISOString().slice(0, 10);
      const existing = perDay.get(date);
      const closed = start === 0 && end === 0;
      if (existing && (!existing.length || closed)) return null;
      const windows = existing ?? [];
      if (!closed) {
        if (windows.some((w) => w.start_minute < end && start < w.end_minute)) return null;
        windows.push({ start_minute: start, end_minute: end });
      }
      perDay.set(date, windows);
      if (perDay.size > 367) return null;
    }
  }
  return [...perDay]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, windows]) => ({
      date,
      windows: windows.sort((a, b) => a.start_minute - b.start_minute),
    }));
}
