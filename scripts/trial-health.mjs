// Shared by trial.mjs and the separately reviewed, root-owned operations CLI.
// Do not include transport errors, URLs or response values in the result.
const services = new Set([
  'api-gateway',
  'identity-service',
  'trip-workspace-service',
  'travel-intelligence-service',
  'finance-service',
  'automation-service',
  'export-worker',
]);

export function healthEndpoints(service) {
  if (!services.has(service)) throw new Error('UNKNOWN_APP');
  if (service === 'export-worker') return ['live'];
  if (service === 'api-gateway') return ['live', 'ready', 'dependencies'];
  return ['live', 'ready'];
}

export async function probeHealth(
  service,
  port,
  endpoint,
  { timeoutMs = 5000, request = fetch } = {},
) {
  if (
    !services.has(service) ||
    !healthEndpoints(service).includes(endpoint) ||
    !['string', 'number'].includes(typeof port) ||
    !/^\d{1,5}$/.test(String(port)) ||
    Number(port) < 1024 ||
    Number(port) > 65535
  ) {
    return { service: 'unknown', endpoint: 'unknown', ok: false, code: 'INVALID_TARGET' };
  }
  const result = (code) => ({ service, endpoint, ok: code === 'OK', code });
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await request(`http://127.0.0.1:${Number(port)}/health/${endpoint}`, {
      signal,
      redirect: 'manual',
    });
    if (!response.ok) {
      await response.body?.cancel();
      return result('HTTP_ERROR');
    }
    const body = await response.json();
    if (body?.service !== service) return result('WRONG_SERVICE');
    return result(body.status === 'ok' ? 'OK' : 'UNHEALTHY');
  } catch (error) {
    if (signal.aborted || error?.name === 'TimeoutError') return result('TIMEOUT');
    return result(error instanceof SyntaxError ? 'INVALID_JSON' : 'CONNECTION_FAILED');
  }
}
