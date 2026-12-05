import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../packages/contracts/package.json', import.meta.url));
const { Server, ServerCredentials, status } = require('@grpc/grpc-js');
const { loadSync } = require('@grpc/proto-loader');
const { PROTO_PATHS, GRPC_LOADER_OPTIONS } = require('./dist/grpc.js');

/** A service-boundary negative fixture sends one incomplete decision to the isolated Trip service. */
export async function startIncompleteDecisionFixture(port, secret, decision) {
  const server = new Server();
  let accepted = 0;
  const service = loadSync(PROTO_PATHS.travel, GRPC_LOADER_OPTIONS)[
    'wolfari.travel.v1.TravelService'
  ];
  server.addService(service, {
    RecommendRouteOrder(call, reply) {
      if (
        call.metadata.get('x-caller-service')[0] !== 'Trip' ||
        call.metadata.get('x-service-secret')[0] !== secret
      )
        return reply({ code: status.PERMISSION_DENIED });
      accepted++;
      reply(null, { result_json: JSON.stringify(decision) });
    },
  });
  await new Promise((resolve, reject) =>
    server.bindAsync('127.0.0.1:' + port, ServerCredentials.createInsecure(), (err) =>
      err ? reject(err) : resolve(),
    ),
  );
  return {
    get received() {
      return accepted;
    },
    close: () => new Promise((resolve) => server.tryShutdown(resolve)),
  };
}
