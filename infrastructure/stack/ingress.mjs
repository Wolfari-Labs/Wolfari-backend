// Ingress for compose.stack.yml, run by the `net` container.
// The apps bind 127.0.0.1 inside the shared network namespace, and Docker port publishing
// forwards to the container's network address, never to its loopback. This forwards the
// published port to the API Gateway, so the gateway stays the only app reachable from the host.
import { connect, createServer } from 'node:net';

const listenHost = process.env.INGRESS_HOST ?? '0.0.0.0';
const listenPort = Number(process.env.INGRESS_PORT ?? 3080);
const gatewayPort = Number(process.env.GATEWAY_PORT ?? 3000);

const server = createServer((client) => {
  const upstream = connect(gatewayPort, '127.0.0.1');
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
  client.pipe(upstream).pipe(client);
});

server.listen(listenPort, listenHost, () => {
  console.log(`ingress ${listenHost}:${server.address().port} -> 127.0.0.1:${gatewayPort}`);
});

for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => server.close(() => process.exit(0)));
