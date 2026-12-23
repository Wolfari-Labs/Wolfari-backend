#!/usr/bin/env node
// POI-HOURS: opening hours that places publish on their own website. For each host this reads
// robots.txt and then one page, the address recorded by Overture; nothing else on the site is opened.
// Input: a JSON list of { key, name, url, category }. Output: "website" rows as CSV.
// Usage: node scripts/poi/curation/hours-web.mjs --places <file.json> --out <file.csv> [--part 1/4] [--seconds 540]
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { serializeCsv } from '../csv.mjs';
import { HOURS_HEADER, implausible, pageHours, pageIsAbout } from './hours.mjs';

const { values: args } = parseArgs({ options: {
  places: { type: 'string' }, out: { type: 'string' }, part: { type: 'string', default: '1/1' }, seconds: { type: 'string', default: '540' }, workers: { type: 'string', default: '24' },
} });
if (!args.places || !args.out) throw new Error('Thiếu --places hoặc --out.');
const AGENT = 'poi-check/1.0';
const stopAt = Date.now() + Number(args.seconds) * 1000;
const today = new Date().toISOString().slice(0, 10);

async function get(url, limit) {
  const response = await fetch(url, { headers: { 'user-agent': AGENT, accept: 'text/html,text/plain' }, signal: AbortSignal.timeout(9000) });
  if (!response.ok || !/text|html/.test(response.headers.get('content-type') ?? 'text')) {
    await response.body?.cancel();
    return { ok: false, text: '' };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    chunks.push(chunk);
    if ((size += chunk.length) > limit) break;
  }
  return { ok: true, text: Buffer.concat(chunks).toString('utf8') };
}
/** Whether robots.txt lets every robot, or this one, open the path. */
function allowed(robots, path) {
  let applies = false, inAgents = false, longest = '', verdict = true;
  for (const line of robots.split(/\r?\n/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    if (/^user-agent$/i.test(field)) {
      if (!inAgents) applies = false;
      inAgents = true;
      applies ||= value.trim() === '*' || /poi-check/i.test(value);
      continue;
    }
    inAgents = false;
    const rule = value.trim();
    if (!applies || !rule || !/^(dis)?allow$/i.test(field)) continue;
    const prefix = rule.replace(/[*$].*$/, '');
    if (path.startsWith(prefix) && prefix.length >= longest.length) [longest, verdict] = [prefix, /^allow$/i.test(field)];
  }
  return verdict;
}

// Node's HTTP client can assert when a site cuts a long page short; that site is simply skipped.
process.on('uncaughtException', (error) => { if (error.code !== 'ERR_ASSERTION') throw error; });

const [part, parts] = args.part.split('/').map(Number);
const list = JSON.parse(await readFile(args.places, 'utf8')).filter((_, i) => i % parts === part - 1);
const doneFile = `${args.out}.done`;
const done = new Set(existsSync(doneFile) ? (await readFile(doneFile, 'utf8')).split('\n') : []);
if (!existsSync(args.out)) await writeFile(args.out, serializeCsv(HOURS_HEADER, []));
const queue = list.filter((place) => !done.has(place.key));
const total = { opened: 0, found: 0, refused: 0, failed: 0 };
async function worker() {
  for (let place = queue.shift(); place && Date.now() < stopAt; place = queue.shift()) {
    try {
      const url = new URL(/^https?:/i.test(place.url) ? place.url : `http://${place.url}`);
      if (!/\.[a-z]{2,}$/i.test(url.hostname)) throw new Error('host');
      const robots = await get(new URL('/robots.txt', url), 100_000);
      if (robots.ok && !allowed(robots.text, url.pathname)) total.refused++;
      else {
        const page = await get(url, 1_500_000);
        total.opened++;
        const hours = page.ok && pageIsAbout(page.text, url.hostname, place.name) ? pageHours(page.text) : null;
        if (hours && !implausible(hours, place.category)) {
          total.found++;
          const row = { wolfari_key: place.key, catalogue_name: place.name, hours, source: 'website', reference: `${url.origin}${url.pathname}`.slice(0, 300), collected_on: today };
          await appendFile(args.out, serializeCsv(HOURS_HEADER, [row]).split(/\r?\n/).slice(1).join('\n'));
        }
      }
    } catch { total.failed++; }
    await appendFile(doneFile, `${place.key}\n`);
  }
}
await Promise.all(Array.from({ length: Number(args.workers) }, worker));
console.log(JSON.stringify({ part: args.part, left: queue.length, ...total }));
process.exit(0);
