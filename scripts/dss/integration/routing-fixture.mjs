import { createServer } from 'node:http';
import { once } from 'node:events';

/** Synthetic, loopback-only OSRM protocol fixture. The dataset and graph
 * revisions are explicitly fixture names. This is not real route evidence.
 */
export async function startRoutingFixture() {
  let calls = 0;
  let travelSeconds = 2700;
  let pending;
  function pauseNext() {
    if (pending) throw Error('Provider gate already armed');
    const entered = Promise.withResolvers(),
      resume = Promise.withResolvers(),
      disconnected = Promise.withResolvers();
    pending = { entered, resume, disconnected };
    const timer = setTimeout(() => {
      entered.reject(Error('Route request did not reach fixture'));
      resume.resolve();
    }, 5000);
    return {
      entered: entered.promise,
      disconnected: disconnected.promise,
      release() {
        clearTimeout(timer);
        resume.resolve();
        if (pending?.entered === entered) pending = undefined;
      },
    };
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.startsWith('/table/v1/driving/')) {
      res.writeHead(404).end();
      return;
    }
    const gate = pending;
    if (gate) {
      pending = undefined;
      res.once('close', () => {
        if (!res.writableEnded) gate.disconnected.resolve();
      });
      gate.entered.resolve();
      await gate.resume.promise;
    }
    const coordinates = url.pathname
      .split('/')
      .at(-1)
      .split(';')
      .map((pair) => pair.split(',').map(Number));
    const select = (key) =>
      url.searchParams
        .get(key)
        .split(';')
        .map((i) => coordinates[Number(i)]);
    const src = select('sources'),
      dst = select('destinations');
    const durations = src.map((a) =>
      dst.map((b) => (a[0] === b[0] && a[1] === b[1] ? 0 : travelSeconds)),
    );
    const points = (coords) => coords.map((location) => ({ location, distance: 0 }));
    calls++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        code: 'Ok',
        durations,
        distances: durations.map((row) => row.map((s) => 2 * s)),
        sources: points(src),
        destinations: points(dst),
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    calls: () => calls,
    pauseNext,
    setTravelSeconds: (seconds) => {
      travelSeconds = seconds;
    },
    close: () => server.listening ? new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    }) : Promise.resolve(),
  };
}
