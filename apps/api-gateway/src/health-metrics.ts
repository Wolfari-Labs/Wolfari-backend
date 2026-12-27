import { cpus, freemem, totalmem } from 'node:os';
import { statfs } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';

const buckets = new Map<number, { count: number; errors: number; ms: number }>();
export function measureRequest(response: ServerResponse) {
  const start = performance.now();
  response.once('finish', () => {
    const second = Math.floor(Date.now() / 1000);
    const entry = buckets.get(second) ?? { count: 0, errors: 0, ms: 0 };
    entry.count++;
    entry.ms += performance.now() - start;
    if (response.statusCode >= 500) entry.errors++;
    buckets.set(second, entry);
    if (buckets.size > 60)
      for (const key of buckets.keys()) if (key <= second - 60) buckets.delete(key);
  });
}

function cpuTimes() {
  return cpus().reduce(
    (sum, { times }) => ({
      idle: sum.idle + times.idle,
      total: sum.total + Object.values(times).reduce((a, b) => a + b, 0),
    }),
    { idle: 0, total: 0 },
  );
}
let previous = cpuTimes();
let cpu: number | null = null;
setInterval(() => {
  const now = cpuTimes();
  const elapsed = now.total - previous.total;
  cpu = elapsed > 0 ? 100 * (1 - (now.idle - previous.idle) / elapsed) : null;
  previous = now;
}, 5000).unref();

export async function healthMetrics() {
  const second = Math.floor(Date.now() / 1000);
  let count = 0,
    errors = 0,
    ms = 0;
  for (const [key, v] of buckets)
    if (key > second - 60) {
      count += v.count;
      errors += v.errors;
      ms += v.ms;
    }
  const disk = await statfs(process.cwd()).catch(() => null);
  const ram = totalmem();
  return {
    cpu,
    ram: ram ? 100 * (1 - freemem() / ram) : null,
    disk: disk?.blocks ? 100 * (1 - disk.bavail / disk.blocks) : null,
    latency_ms: count ? ms / count : null,
    error_rate: count ? (100 * errors) / count : null,
  };
}
