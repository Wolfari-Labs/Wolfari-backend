/**
 * Where backend processes listen and which addresses they accept for each other.
 *
 * - `loopback` (default): every process binds 127.0.0.1 and only calls 127.0.0.1 targets. Used by
 *   `pnpm dev` and the single-host trial, and the only mode production accepts, because internal
 *   gRPC and HTTP are plaintext (authenticated with shared secrets, not encrypted).
 * - `container`: each process runs in its own container on a private Docker network
 *   (compose.stack.yml). Processes bind 0.0.0.0 and may also call a business service by its
 *   Docker service name, such as `trip-workspace-service:3202`.
 */
import type { AppName } from './environment';

export type InternalNetworkMode = 'loopback' | 'container';

type Values = Record<string, unknown>;
type Config = { get(key: string): unknown };

const LOOPBACK = '127.0.0.1';
// Docker service names of the business services in compose.stack.yml. Only these are accepted,
// so a caller's secret goes nowhere else: another name may be another container of the stack
// (postgres, api-gateway...) or, if Docker does not know it, be looked up on the host's DNS.
const SERVICE_NAMES: ReadonlySet<string> = new Set<AppName>([
  'identity-service',
  'trip-workspace-service',
  'travel-intelligence-service',
  'finance-service',
  'automation-service',
]);

export function internalNetworkMode(values: Values = process.env): InternalNetworkMode {
  const mode = values.WOLFARI_INTERNAL_NETWORK;
  if (mode === undefined || mode === '' || mode === 'loopback') return 'loopback';
  if (mode !== 'container')
    throw new Error('WOLFARI_INTERNAL_NETWORK must be loopback or container');
  if (values.NODE_ENV === 'production')
    throw new Error(
      'WOLFARI_INTERNAL_NETWORK=container is not allowed in production: no internal TLS',
    );
  return 'container';
}

export function internalNetworkModeFor(config: Config): InternalNetworkMode {
  const production =
    config.get('NODE_ENV') === 'production' || process.env.NODE_ENV === 'production';
  return internalNetworkMode({
    WOLFARI_INTERNAL_NETWORK:
      config.get('WOLFARI_INTERNAL_NETWORK') ?? process.env.WOLFARI_INTERNAL_NETWORK,
    NODE_ENV: production ? 'production' : config.get('NODE_ENV'),
  });
}

/** Address of the process's own HTTP and gRPC servers. */
export function internalBindHost(mode: InternalNetworkMode = internalNetworkMode()): string {
  return mode === 'container' ? '0.0.0.0' : LOOPBACK;
}

function internalHost(host: string, mode: InternalNetworkMode): boolean {
  return host === LOOPBACK || (mode === 'container' && SERVICE_NAMES.has(host));
}

const servicePort = (value: string) => Number(value) >= 1024 && Number(value) <= 65535;

/** `host:port` gRPC target of another backend process. */
export function isInternalGrpcTarget(
  value: string,
  mode: InternalNetworkMode = internalNetworkMode(),
): boolean {
  const match = /^([^:]+):(\d+)$/.exec(value);
  return Boolean(match && internalHost(match[1]!, mode) && servicePort(match[2]!));
}

/** `http://host:port` base URL, without a path, of another backend process. */
export function isInternalHttpUrl(
  value: string,
  mode: InternalNetworkMode = internalNetworkMode(),
): boolean {
  const match = /^http:\/\/([^:/]+):(\d+)$/.exec(value);
  return Boolean(match && internalHost(match[1]!, mode) && servicePort(match[2]!));
}
