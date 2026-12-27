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
import { FinanceAdminService } from './admin.service';

/** Operator console. Gateway only. */
@Controller('internal/admin')
@UseGuards(adminGuard('GATEWAY_FINANCE_SECRET'))
@UseFilters(AdminErrors)
export class FinanceAdminController {
  constructor(private readonly admin: FinanceAdminService) {}

  @Get('users/:id/impact')
  async impact(@Param('id') id: string) {
    return adminData({ count: await this.admin.heldFunds(id) });
  }

  @Get('trips/:id')
  async fund(@Param('id') id: string) {
    return adminData(await this.admin.fundState(id));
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

  @Get('payments')
  async payments(@Query() query: unknown) {
    return adminData(await this.admin.payments(adminFields(query, ['state', 'limit', 'cursor'])));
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
