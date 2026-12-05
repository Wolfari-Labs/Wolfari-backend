// Normalize only losslessly understood access hours. All times are local to the POI.
const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
export const hoursParserVersion = 'dss-hours-v1';

function parseDays(value) {
  const days = new Set();
  for (const part of (value ?? 'Mo-Su').split(',')) {
    const [first, last = first] = part.split('-');
    const a = weekdays.indexOf(first);
    const b = weekdays.indexOf(last);
    if (a < 0 || b < 0) return null;
    for (let i = a; ; i = (i + 1) % 7) {
      days.add(i + 1);
      if (i === b) break;
    }
  }
  return [...days];
}

function minutes(value, closing) {
  const [hour, minute] = value.split(':').map(Number);
  if (minute >= 60 || hour > 24 || (hour === 24 && (minute || !closing))) return null;
  return hour * 60 + minute;
}

export function parseAccessHours(raw) {
  const base = { raw: raw || null, timezone: 'Asia/Ho_Chi_Minh', parser_version: hoursParserVersion };
  if (!raw?.trim()) return { ...base, status: 'NOT_AVAILABLE', weekly: null };
  const invalid = { ...base, status: 'PARSE_FAILED', weekly: null };
  const weekly = [];
  const assigned = new Set();
  const expression = raw.trim() === '24/7' ? 'Mo-Su 00:00-24:00' : raw.trim();
  for (const clause of expression.split(';')) {
    const rule = /^(?:((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+)?(off|closed|\d{2}:\d{2}-\d{2}:\d{2}(?:,\s*\d{2}:\d{2}-\d{2}:\d{2})*)$/.exec(clause.trim());
    if (!rule) return invalid;
    if (rule[1]?.split(',').some(s => s.split('-').length > 2)) return invalid;
    const days = parseDays(rule[1]);
    if (!days || days.some(d => assigned.has(d))) return invalid;
    days.forEach(d => assigned.add(d));
    if (['closed','off'].includes(rule[2])) continue;
    for (const pair of rule[2].split(',')) {
      const [start, end] = pair.trim().split('-');
      const opens = minutes(start, false);
      const closes = minutes(end, true);
      if (opens === null || closes === null || opens === closes) return invalid;
      for (const day of days) weekly.push({ day, opens, closes, end_day_offset: Number(closes < opens) });
    }
  }
  return { ...base, status: 'SOURCE_SUPPORTED', weekly };
}
