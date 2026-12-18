import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common';
import { currentCorrelationId, isInternalHttpUrl } from '@wolfari/common';

export async function checkDependency(target: string | undefined, expectedService?: string): Promise<'up' | 'down'> {
  try {
    if (!target || !isInternalHttpUrl(target)) return 'down';
    const response = await fetch(`${target}/health/ready`, {
      signal: AbortSignal.timeout(2000),
      redirect: 'error',
    });
    if (response.ok && expectedService) {
      const body = (await response.json()) as { status?: string; service?: string };
      return body.status === 'ok' && body.service === expectedService ? 'up' : 'down';
    }
    await response.body?.cancel();
    return response.ok ? 'up' : 'down';
  } catch {
    return 'down';
  }
}

const dependencies = {
  identity: 'identity-service',
  trip: 'trip-workspace-service',
  travel: 'travel-intelligence-service',
  finance: 'finance-service',
  automation: 'automation-service',
};

function probe(name: keyof typeof dependencies) {
  return checkDependency(
    process.env[name.toUpperCase() + '_HTTP_URL'],
    process.env.WOLFARI_DEPLOYMENT_PROFILE === 'single-host-production'
      ? dependencies[name]
      : undefined,
  );
}

@Controller('health')
export class GatewayReadinessController {
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready() {
    // Keep core trip editing available if a non-core provider is temporarily down.
    const [identity, trip] = await Promise.all([probe('identity'), probe('trip')]);
    const body = {
      status: identity === 'up' && trip === 'up' ? 'ok' : 'error',
      service: 'api-gateway',
      checks: { identity, trip },
      correlation_id: currentCorrelationId(),
    };
    if (body.status === 'error') throw new ServiceUnavailableException(body);
    return body;
  }

  @Get('dependencies')
  @Header('Cache-Control', 'no-store')
  async dependencies() {
    const names: (keyof typeof dependencies)[] = ['identity', 'trip', 'finance', 'automation'];
    if (process.env.TRAVEL_HTTP_URL || process.env.WOLFARI_DEPLOYMENT_PROFILE === 'single-host-production')
      names.push('travel');
    const values = await Promise.all(names.map(probe));
    const body = {
      status: values.every((value) => value === 'up') ? 'ok' : 'degraded',
      service: 'api-gateway',
      checks: Object.fromEntries(names.map((name, index) => [name, values[index]])),
      correlation_id: currentCorrelationId(),
    };
    if (body.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }
}
