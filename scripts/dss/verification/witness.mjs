// Independent verifier for fully scheduled, normalized foundation witnesses.
// Inputs use explicit instants and seconds, and are independent of service DTOs.
const instant = (value) => {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(value))
    throw Error('EXPLICIT_INSTANT_REQUIRED');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw Error('INVALID_INSTANT');
  return ms;
};
function interval([start, end]) {
  const pair = [instant(start), instant(end)];
  if (pair[0] >= pair[1]) throw Error('INVALID_INTERVAL');
  return pair;
}

export function checkCompleteWitness(day, actual) {
  const issues = [];
  const requested = new Map(day.by_occurrence.map((v) => [v.id, v]));
  if (requested.size !== day.by_occurrence.length) throw Error('DUPLICATE_INPUT');
  const [opens, closes] = interval(day.window);
  const seen = new Set();
  let previous = null;
  for (const row of actual) {
    const def = requested.get(row.id);
    if (!def) {
      issues.push('UNREQUESTED:' + row.id);
      continue;
    }
    if (seen.has(row.id)) issues.push('REPEATED:' + row.id);
    seen.add(row.id);
    const [start, end] = interval([row.start, row.end]);
    if (def.fixed) {
      const fixed = interval(def.fixed);
      if (start !== fixed[0] || end !== fixed[1]) issues.push('MOVED_FIXED:' + row.id);
    } else {
      if (start < opens || end > closes) issues.push('DAY_WINDOW:' + row.id);
      const windows = def.windows?.map(interval);
      if (!windows) issues.push('HOURS_UNCHECKED:' + row.id);
      else if (!windows.some(([lo, hi]) => lo <= start && end <= hi))
        issues.push('OUTSIDE_OPENING:' + row.id);
    }
    if (end - start !== def.duration_minutes * 60000) issues.push('DURATION:' + row.id);
    if (previous) {
      const src = day.nodes.indexOf(previous.place),
        dst = day.nodes.indexOf(def.place);
      const seconds = day.directed_seconds[src]?.[dst];
      if (seconds == null) issues.push('ROUTE_UNCHECKED:' + row.id);
      else if (!Number.isFinite(seconds) || seconds < 0) throw Error('MALFORMED_ROUTE');
      else if (previous.end + seconds * 1000 > start) issues.push('TRANSFER_DEFICIT:' + row.id);
    }
    previous = { place: def.place, end };
  }
  for (const id of requested.keys()) if (!seen.has(id)) issues.push('MISSING:' + id);
  return issues;
}
