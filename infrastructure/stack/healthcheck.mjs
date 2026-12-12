// Container healthcheck for compose.stack.yml. Exit 0 only when the app reports itself ready.
const ports = {
  'api-gateway': ['GATEWAY_PORT', 3000],
  'identity-service': ['IDENTITY_PORT', 3101],
  'trip-workspace-service': ['TRIP_PORT', 3102],
  'travel-intelligence-service': ['TRAVEL_PORT', 3103],
  'finance-service': ['FINANCE_PORT', 3104],
  'automation-service': ['AUTOMATION_PORT', 3105],
  'export-worker': ['EXPORT_WORKER_PORT', 3106],
};
const app = process.env.WOLFARI_APP ?? '';
const [key, fallback] = ports[app] ?? [];
if (!key) process.exit(1);
// The export worker has no dependencies to report, so it only exposes liveness.
const endpoint = app === 'export-worker' ? 'live' : 'ready';
try {
  const response = await fetch(
    `http://127.0.0.1:${process.env[key] ?? fallback}/health/${endpoint}`,
    {
      signal: AbortSignal.timeout(4000),
    },
  );
  const body = await response.json();
  process.exit(response.ok && body.service === app && body.status === 'ok' ? 0 : 1);
} catch {
  process.exit(1);
}
