import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { adminData, AdminErrors, adminFields, adminGuard, AdminOperator } from '@wolfari/common';
import { TripAdminService } from './admin.service';

/** Operator console. Gateway only. */
@Controller('internal/admin')
@UseGuards(adminGuard('GATEWAY_TRIP_SECRET'))
@UseFilters(AdminErrors)
export class TripAdminController {
  constructor(private readonly admin: TripAdminService) {}

  @Get('overview')
  async overview() {
    return adminData(await this.admin.overview());
  }

  @Get('users/:id/impact')
  async impact(@Param('id') id: string) {
    return adminData({ count: await this.admin.ownedTrips(id) });
  }

  @Get('trips')
  async list(@Query() query: unknown) {
    return adminData(
      await this.admin.list(
        adminFields(query, ['q', 'status', 'member_user_id', 'limit', 'cursor']),
      ),
    );
  }

  @Get('trips/:id')
  async detail(@Param('id') id: string) {
    return adminData(await this.admin.detail(id));
  }

  @Post('trips/:id/support-view')
  @HttpCode(200)
  async supportView(
    @AdminOperator() operator: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return adminData(
      await this.admin.supportView(operator, id, adminFields(body, ['reason']).reason),
    );
  }

  @Get('queue')
  async queue() {
    return adminData(await this.admin.queue());
  }

  @Get('events')
  async events(@Query() query: unknown) {
    return adminData(await this.admin.events(adminFields(query, ['status', 'limit', 'cursor'])));
  }

  @Post('events/:id/replay')
  @HttpCode(200)
  async replay(@AdminOperator() operator: string, @Param('id') id: string, @Body() body: unknown) {
    return adminData(await this.admin.replay(operator, id, adminFields(body, ['reason']).reason));
  }

  @Get('operations')
  async operations(@Query() query: unknown) {
    return adminData(await this.admin.operations(adminFields(query, ['state', 'limit', 'cursor'])));
  }

  @Post('operations/:id/retry')
  @HttpCode(200)
  async retry(@AdminOperator() operator: string, @Param('id') id: string, @Body() body: unknown) {
    return adminData(await this.admin.retry(operator, id, adminFields(body, ['reason']).reason));
  }

  @Get('audit-logs')
  async audit(@Query() query: unknown) {
    return adminData(
      await this.admin.audit(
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
