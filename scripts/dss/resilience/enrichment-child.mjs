// Child-process transport fixture. Only the test runner imports this entry point.
import { runJobs } from '../../poi/dss-enrichment.mjs';

let calls = 0;
const [dir, command, epoch, scenario] = process.argv.slice(2);
if (!process.send || !dir || !scenario) throw new Error('Requires an IPC parent and test scenario');
const html = '<script type="application/ld+json">' + JSON.stringify({
  name:'Museum of Cham Sculpture',
  openingHoursSpecification:{dayOfWeek:'Monday',opens:'09:00',closes:'17:00'},
}) + '</script>';
const result = await runJobs(command, dir, 'TEST_FIXTURE-schedule-v1', {
  now: () => Number(epoch),
  fetchSource: async url => {
    calls++;
    process.send({ url, calls });
    if (scenario === 'interrupt' && calls === 2) await new Promise(() => setInterval(() => {}, 10000));
    if (scenario === 'unavailable') return { status:503 };
    return {status:200,html};
  },
});
process.send({ done:true, rows:result.rows.map(r=>({key:r.k, state:r.state, attempts:r.attempts, next:r.next_try, result:r.result})) });
