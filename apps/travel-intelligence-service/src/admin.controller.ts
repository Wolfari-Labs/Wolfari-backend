import {
  Body,
  Controller,
  Get,
  Injectable,
  Param,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  adminData,
  AdminErrors,
  adminFields,
  adminGuard,
  AdminOperator,
  AdminProviders,
} from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { TRAVEL_PROVIDERS } from './provider-settings';
import { osrmBase } from './route.service';

@Injectable()
export class TravelAdminService {
  readonly settings: AdminProviders;
  constructor(
    private readonly db: DatabaseProvider,
    private readonly config: ConfigService,
  ) {
    this.settings = new AdminProviders(db, Object.values(TRAVEL_PROVIDERS));
  }

  /** Whether a key exists is shown; the key itself never is. */
  async providers() {
    const [settings, usage, cache] = await Promise.all([
      this.settings.list(),
      this.db.query<{ provider: string; calls: number; last_call_at: Date }>(
        `SELECT provider,CASE WHEN usage_day=(now() AT TIME ZONE 'UTC')::date THEN calls ELSE 0 END AS calls,
          last_call_at FROM provider_usage`,
      ),
      this.db.query<{ provider: string; at: Date }>(
        "SELECT provider,max(fetched_at) AS at FROM provider_cache WHERE status<>'ERROR' GROUP BY provider",
      ),
    ]);
    const mock = this.config.get<string>('TRAVEL_WEATHER_MOCK')?.trim() === 'true';
    const configured: Record<string, boolean> = {
      OPEN_METEO: !mock,
      GEOAPIFY: Boolean(this.config.get<string>('GEOAPIFY_API_KEY')?.trim()),
      OSRM: Boolean(osrmBase(this.config, 'DRIVING')),
    };
    return settings.map((row) => {
      const used = usage.rows.find((entry) => entry.provider === row.provider);
      return {
        ...row,
        source: mock && row.provider === 'OPEN_METEO' ? 'MOCK' : row.provider,
        configured: configured[row.provider] ?? false,
        calls_today: row.max_daily_limit === null ? null : (used?.calls ?? 0),
        last_call_at: used?.last_call_at.toISOString() ?? null,
        last_success_at:
          cache.rows.find((entry) => entry.provider === row.provider)?.at.toISOString() ?? null,
      };
    });
  }
}

/** Operator console: provider settings (docs/architecture/admin-console.md). Gateway only. */
@Controller('internal/admin')
@UseGuards(adminGuard('GATEWAY_TRAVEL_SECRET'))
@UseFilters(AdminErrors)
export class TravelAdminController {
  constructor(private readonly admin: TravelAdminService) {}

  @Get('providers')
  async providers() {
    return adminData({ items: await this.admin.providers() });
  }

  @Put('configs/:module')
  async update(
    @Param('module') module: string,
    @Body() body: unknown,
    @AdminOperator() operator: string,
  ) {
    return adminData(await this.admin.settings.update(module, body, operator));
  }

  @Get('audit-logs')
  async audit(@Query() query: unknown) {
    return adminData(
      await this.admin.settings.audit(
        adminFields(query, [
          'action',
          'actor_user_id',
          'target_id',
          'from',
          'to',
          'limit',
          'cursor',
        ]),
      ),
    );
  }
}
