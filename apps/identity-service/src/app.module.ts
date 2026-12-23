import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InfrastructureModule } from '@wolfari/common';
import { DatabaseModule } from '@wolfari/database';
import { IdentityService } from './identity.service';
import { NotificationEligibilityService } from './notification-eligibility.service';
import { IdentityController } from './identity.controller';
import { IdentityGrpcController } from './identity.grpc';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AvatarService } from './avatar.service';
import { IdentityDependenciesController, OutboxService } from './outbox.service';
import { createGoogleOAuth, GOOGLE_OAUTH } from './google-oauth';

@Module({
  imports: [InfrastructureModule.forApp('identity-service'), DatabaseModule.forService('identity')],
  controllers: [IdentityController, AdminController, IdentityGrpcController, IdentityDependenciesController],
  providers: [IdentityService, AdminService, AvatarService, OutboxService, NotificationEligibilityService, {
    provide: GOOGLE_OAUTH,
    inject: [ConfigService],
    useFactory: (config: ConfigService) => createGoogleOAuth(Object.fromEntries([
      'NODE_ENV', 'WEB_ORIGIN', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REDIRECT_URIS', 'GOOGLE_OAUTH_TOKEN_URL', 'GOOGLE_OAUTH_CERTS_URL',
    ].map(key => [key, config.get<string>(key)]))),
  }],
})
export class AppModule {}
