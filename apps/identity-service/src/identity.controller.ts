import { Body, Catch, Controller, Delete, ExceptionFilter, Get, Headers, HttpCode, HttpException, HttpStatus, Param, Patch, Post, Query, Req, Res, UploadedFile, UseFilters, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { currentCorrelationId } from '@wolfari/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { IdentityError, IdentityService } from './identity.service';
import { AvatarService } from './avatar.service';

export function data(value: unknown) { return { data: value, meta: { correlation_id: currentCorrelationId() } }; }
function accepted() { return data({ message_code: 'REQUEST_ACCEPTED', correlation_id: currentCorrelationId() }); }
export function strict(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) throw new IdentityError('VALIDATION_FAILED', 400);
  return input as Record<string, unknown>;
}
/** The body must have exactly one of the listed key sets (e.g. link token vs. email + code). */
export function oneOf(input: unknown, shapes: string[][]): Record<string, unknown> {
  const body = strict(input, [...new Set(shapes.flat())]);
  const keys = Object.keys(body).sort().join();
  if (!shapes.some(shape => [...shape].sort().join() === keys)) throw new IdentityError('VALIDATION_FAILED', 400);
  return body;
}

@Catch()
export class SafeErrors implements ExceptionFilter {
  catch(error: unknown, host: import('@nestjs/common').ArgumentsHost) {
    const response = host.switchToHttp().getResponse<ServerResponse>();
    const known = error instanceof IdentityError;
    const invalidPassword = error instanceof Error && error.message === 'PASSWORD_POLICY';
    const status = known ? error.status : invalidPassword ? 400 : error instanceof HttpException ? error.getStatus() : HttpStatus.SERVICE_UNAVAILABLE;
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(JSON.stringify({ error: { code: known ? error.code : status >= 400 && status < 500 ? 'VALIDATION_FAILED' : 'SERVICE_UNAVAILABLE', message: known ? error.publicMessage : 'Không thể hoàn tất yêu cầu', details: known ? error.details : null, retryable: status === 503 }, meta: { correlation_id: currentCorrelationId() } }));
  }
}

@Controller('internal/identity')
@UseFilters(SafeErrors)
export class IdentityController {
  constructor(private readonly identity: IdentityService, private readonly avatars: AvatarService) {}

  private async current(authorization: string | undefined, allowUnverified = false) {
    if (!authorization?.startsWith('Bearer ')) throw new IdentityError('UNAUTHENTICATED', 401);
    return this.identity.validateAccess(authorization.slice(7), allowUnverified);
  }

  @Post('auth/register') @HttpCode(202)
  async register(@Body() input: unknown) { await this.identity.register(strict(input, ['email', 'password', 'full_name'])); return accepted(); }

  @Post('auth/login') @HttpCode(200)
  async login(@Body() input: unknown, @Headers('x-device-label') device?: string) { return data(await this.identity.login(strict(input, ['email', 'password']), device)); }

  @Post('auth/google') @HttpCode(200)
  async google(@Body() input: unknown, @Headers('x-device-label') device?: string) { return data(await this.identity.googleLogin(oneOf(input, [['code', 'code_verifier', 'redirect_uri']]), device)); }

  @Post('auth/reauthenticate') @HttpCode(200)
  async reauthenticate(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const { user, familyId } = await this.current(authorization);
    return data(await this.identity.reauthenticate(user.id, familyId, oneOf(input, [['password'], ['google_code', 'code_verifier', 'redirect_uri']])));
  }

  @Post('me/oauth/google') @HttpCode(200)
  async linkGoogle(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const { user, familyId } = await this.current(authorization);
    return data(await this.identity.linkGoogle(user.id, familyId, oneOf(input, [['code', 'code_verifier', 'redirect_uri', 'reauthentication_token']])));
  }

  @Post('auth/refresh') @HttpCode(200)
  async refresh(@Body() input: unknown) { return data(await this.identity.refresh(strict(input, ['refresh_token']).refresh_token)); }

  @Post('auth/email-verifications') @HttpCode(202)
  async resend(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    // Signed out (right after registration, before the first login): { email }, always accepted.
    if (authorization === undefined) {
      await this.identity.requestEmailVerification(strict(input, ['email']).email);
      return accepted();
    }
    strict(input ?? {}, []);
    const { user } = await this.current(authorization, true);
    await this.identity.emailVerification(user.id);
    return accepted();
  }

  @Post('auth/email-verifications/confirm') @HttpCode(200)
  async verify(@Body() input: unknown) { await this.identity.confirmEmail(oneOf(input, [['token'], ['email', 'code']])); return accepted(); }

  @Post('auth/password-reset-requests') @HttpCode(202)
  async resetRequest(@Body() input: unknown) { await this.identity.resetRequest(strict(input, ['email']).email); return accepted(); }

  @Post('auth/password-resets') @HttpCode(200)
  async reset(@Body() input: unknown) { await this.identity.resetPassword(oneOf(input, [['token', 'new_password'], ['email', 'code', 'new_password']])); return accepted(); }

  @Get('me')
  async me(@Headers('authorization') authorization: string | undefined) { const { user } = await this.current(authorization, true); return data(await this.identity.profile(user.id)); }

  @Patch('me')
  async patchMe(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const { user } = await this.current(authorization);
    const body = strict(input, ['full_name', 'avatar_object_key', 'expected_version']);
    if ('avatar_object_key' in body) await this.avatars.validateKey(user.id, body.avatar_object_key);
    return data(await this.identity.updateProfile(user.id, body));
  }

  @Post('me/password-change') @HttpCode(200)
  async passwordChange(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const { user } = await this.current(authorization);
    const body = strict(input, ['current_password', 'new_password']);
    await this.identity.changePassword(user.id, body.current_password, body.new_password);
    return accepted();
  }

  @Post('me/password') @HttpCode(200)
  async firstPassword(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const { user, familyId } = await this.current(authorization);
    const body = oneOf(input, [['reauthentication_token', 'new_password']]);
    await this.identity.setFirstPassword(user.id, familyId, body.reauthentication_token, body.new_password);
    return accepted();
  }

  @Get('me/sessions')
  async sessions(@Headers('authorization') authorization: string | undefined, @Query('limit') rawLimit?: string, @Query('cursor') cursor?: string) {
    const { user } = await this.current(authorization);
    return data(await this.identity.sessions(user.id, rawLimit === undefined ? 20 : Number(rawLimit), cursor));
  }

  @Delete('me/sessions/:sessionId') @HttpCode(204)
  async revoke(@Headers('authorization') authorization: string | undefined, @Param('sessionId') sessionId: string) {
    const { user } = await this.current(authorization);
    await this.identity.revokeSession(user.id, sessionId);
  }

  @Post('auth/logout') @HttpCode(204)
  async logout(@Headers('authorization') authorization: string | undefined, @Body() input: unknown) {
    const { user } = await this.current(authorization, true);
    await this.identity.revokeSession(user.id, strict(input, ['session_id']).session_id);
  }

  @Post('me/avatar') @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async upload(@Headers('authorization') authorization: string | undefined, @UploadedFile() file: { buffer: Buffer; size: number; mimetype: string } | undefined) {
    const { user } = await this.current(authorization);
    return data(await this.avatars.upload(user.id, file));
  }

  @Get('me/avatar')
  async avatar(@Headers('authorization') authorization: string | undefined, @Res() response: ServerResponse) {
    const { user } = await this.current(authorization);
    if (!user.avatar_object_key) throw new IdentityError('RESOURCE_NOT_FOUND', 404);
    const stream = await this.avatars.read(user.avatar_object_key);
    stream.on('error', () => {
      if (!response.headersSent) { response.statusCode = 503; response.end(); }
      else response.destroy();
    });
    response.setHeader('Content-Type', 'image/png');
    response.setHeader('Cache-Control', 'private, no-store');
    stream.pipe(response);
  }

  @Get('auth/local/:action')
  localPage(@Param('action') action: string, @Query('token') token: string, @Res() response: ServerResponse, @Req() request: IncomingMessage) {
    if (process.env.NODE_ENV === 'production' || !['verify', 'reset'].includes(action) || typeof token !== 'string' || token.length > 200 || request.headers['x-service-secret'] === undefined) throw new IdentityError('RESOURCE_NOT_FOUND', 404);
    const endpoint = action === 'verify' ? '/api/v1/auth/email-verifications/confirm' : '/api/v1/auth/password-resets';
    const title = action === 'verify' ? 'Xác minh email' : 'Đặt lại mật khẩu';
    const safeToken = JSON.stringify(token).replaceAll('<', '\\u003c');
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'");
    response.end(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>${title}</title><style>body{font:16px system-ui,sans-serif;max-width:420px;margin:12vh auto;padding:24px;color:#173746;background:#f5faf9}h1{font-size:26px}p{line-height:1.6;color:#52646e}button,a{display:block;box-sizing:border-box;width:100%;padding:14px 16px;border:0;border-radius:12px;background:#167c78;color:white;font:inherit;text-align:center;text-decoration:none;cursor:pointer}button:disabled{opacity:.6}input{box-sizing:border-box;width:100%;margin:10px 0 18px;padding:12px;font:inherit;border:1px solid #b5c8c5;border-radius:10px}[hidden]{display:none!important}</style><h1>${title}</h1><p>Liên kết chỉ có hiệu lực một lần.</p><form id="form">${action === 'reset' ? '<label>Mật khẩu mới (8–128 ký tự)<input type="password" name="new_password" required autocomplete="new-password" autocapitalize="none" spellcheck="false"></label>' : ''}<button>Xác nhận</button></form><p id="message" role="status"></p><a id="return" hidden href="wolfarimobile://${action === 'verify' ? 'verify-email' : 'sign-in'}">Mở Wolfari</a><script>
const token=${safeToken},form=document.getElementById('form'),message=document.getElementById('message'),button=form.querySelector('button');let locked=false;
form.addEventListener('submit',async event=>{event.preventDefault();if(locked)return;const body={token};
${action === 'reset' ? "body.new_password=new FormData(form).get('new_password');const length=Array.from(body.new_password).length;if(length<8||length>128){message.textContent='Mật khẩu phải có từ 8 đến 128 ký tự.';return;}" : ''}
locked=true;button.disabled=true;message.textContent='Đang xử lý…';
try{const result=await fetch('${endpoint}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
if(result.ok){form.reset();form.hidden=true;message.textContent='Hoàn tất. Bạn có thể trở lại Wolfari.';document.getElementById('return').hidden=false;}
else if(result.status>=500){form.reset();message.textContent='Chưa xác định được kết quả. Hãy kiểm tra đăng nhập trước khi yêu cầu liên kết mới.';}
else{locked=false;button.disabled=false;message.textContent=result.status===400?'Mã đã hết hạn, đã dùng hoặc thông tin chưa hợp lệ.':result.status===429?'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.':'Chưa thể hoàn tất yêu cầu. Vui lòng thử lại sau.';}}
catch{form.reset();message.textContent='Mất kết nối; chưa xác định được kết quả. Hãy kiểm tra đăng nhập trước khi yêu cầu liên kết mới.';}});</script></html>`);
  }
}
