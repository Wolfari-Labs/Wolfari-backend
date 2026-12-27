import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  UseFilters,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { data, SafeErrors, strict } from './identity.controller';
import { IdentityError, IdentityService } from './identity.service';

/** Query strings are flat: repeated or nested parameters are rejected, not merged. */
function filters<K extends string>(input: unknown, allowed: K[]): Partial<Record<K, string>> {
  const query = strict(input, allowed);
  if (Object.values(query).some((value) => typeof value !== 'string'))
    throw new IdentityError('VALIDATION_FAILED', 400);
  return query as Partial<Record<K, string>>;
}

/** Second gate after the Gateway: the role is read from the database, never from the JWT. */
@Controller('internal/identity/admin')
@UseFilters(SafeErrors)
export class AdminController {
  constructor(
    private readonly identity: IdentityService,
    private readonly admin: AdminService,
  ) {}

  private async operator(authorization: string | undefined): Promise<string> {
    if (!authorization?.startsWith('Bearer ')) throw new IdentityError('UNAUTHENTICATED', 401);
    const { user } = await this.identity.validateAccess(authorization.slice(7));
    if (user.system_role !== 'ADMIN') throw new IdentityError('PERMISSION_DENIED', 403);
    return user.id;
  }

  @Get('overview')
  async overview(@Headers('authorization') authorization: string | undefined) {
    await this.operator(authorization);
    return data({ users: await this.admin.overview() });
  }

  @Get('users')
  async users(
    @Headers('authorization') authorization: string | undefined,
    @Query() query: unknown,
  ) {
    await this.operator(authorization);
    return data(
      await this.admin.users(
        filters(query, ['q', 'status', 'role', 'verified', 'limit', 'cursor']),
      ),
    );
  }

  /** For the Gateway, which puts names next to the ids that Trip and Finance return. */
  @Get('names')
  async names(
    @Headers('authorization') authorization: string | undefined,
    @Query() query: unknown,
  ) {
    await this.operator(authorization);
    return data(await this.admin.names(filters(query, ['ids']).ids));
  }

  @Get('users/:id')
  async user(@Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    await this.operator(authorization);
    return data(await this.admin.user(id));
  }

  @Post('users/:id/lock')
  @HttpCode(200)
  async lock(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    const actor = await this.operator(authorization);
    const body = strict(input, ['reason', 'expected_version']);
    return data(await this.admin.setStatus(actor, id, 'LOCKED', body));
  }

  @Post('users/:id/unlock')
  @HttpCode(200)
  async unlock(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    const actor = await this.operator(authorization);
    const body = strict(input, ['reason', 'expected_version']);
    return data(await this.admin.setStatus(actor, id, 'ACTIVE', body));
  }

  @Post('users/:id/revoke-session')
  @HttpCode(200)
  async revokeSession(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    const actor = await this.operator(authorization);
    const body = strict(input, ['reason', 'session_id']);
    return data(
      await this.admin.revokeSessions(actor, id, {
        reason: body.reason,
        session_id: body.session_id,
      }),
    );
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(200)
  async revokeSessions(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    const actor = await this.operator(authorization);
    return data(await this.admin.revokeSessions(actor, id, strict(input, ['reason'])));
  }

  @Get('queue')
  async queue(@Headers('authorization') authorization: string | undefined) {
    await this.operator(authorization);
    return data(await this.admin.queue());
  }

  @Get('events')
  async events(
    @Headers('authorization') authorization: string | undefined,
    @Query() query: unknown,
  ) {
    await this.operator(authorization);
    return data(await this.admin.events(filters(query, ['status', 'limit', 'cursor'])));
  }

  @Post('events/:id/replay')
  @HttpCode(200)
  async replay(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() input: unknown,
  ) {
    const actor = await this.operator(authorization);
    return data(await this.admin.replay(actor, id, strict(input, ['reason']).reason));
  }

  @Get('audit-logs')
  async audit(
    @Headers('authorization') authorization: string | undefined,
    @Query() query: unknown,
  ) {
    await this.operator(authorization);
    return data(
      await this.admin.audit(
        filters(query, ['action', 'actor_user_id', 'target_id', 'from', 'to', 'limit', 'cursor']),
      ),
    );
  }
}
