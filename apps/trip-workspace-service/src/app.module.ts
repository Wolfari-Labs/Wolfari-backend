import { TripManagementService } from './trip-management.service';
import { DresscodeService } from './dresscode/dresscode.service';
import { DresscodeGrpcHandlers } from './dresscode.grpc';
import { DresscodeNotificationContextService } from './dresscode-notification-context';
import { PlanPdfService } from './plan-pdf.service';
import { PlanItemsService } from './planning/plan-items.service';
import { DssRouteService } from './planning/dss-route.service';
import { RecommendationService } from './planning/recommendation.service';
import { TravelClient } from './planning/travel.client';
import { PlanService } from './planning/plan.service';
import { DestinationDraftService } from './planning/destination-draft.service';
import { PlanConflictsService } from './planning/plan-conflicts.service';
import { LocationService } from './planning/location.service';
import { MembershipRepository } from './membership/membership.repository';
import { MemberProfilesService } from './membership/member-profiles.service';
import { LifecycleFinanceClient } from './operations/lifecycle-finance.client';
import { LifecycleService } from './operations/lifecycle.service';
import { FinanceOperationService } from './operations/finance-operation.service';
import { PlanGrpcHandlers } from './planning/plan.grpc';
import { DressCodeService } from './planning/dress-code.service';
import { TripAdminController } from './admin.controller';
import { TripAdminService } from './admin.service';
import { Module } from '@nestjs/common';
import { DressCodeImageService } from './planning/dress-code-image.service';
import { TripCoverService } from './trip-cover.service';
import { InfrastructureModule } from '@wolfari/common';
import { DatabaseModule } from '@wolfari/database';
import { TripAccessService } from './trip-access.service';
import { TripGrpcController } from './trip.grpc';
import { TripPlanAccessService } from './trip-plan-access.service';
import { TripService } from './trip.service';
import { TripRecapService } from './trip-recap.service';
import { TripInvitationsService } from './trip-invitations.service';
import { TripOutboxService, TripDependenciesController } from './trip-outbox.service';

@Module({
  imports: [
    InfrastructureModule.forApp('trip-workspace-service'),
    DatabaseModule.forService('trip'),
  ],
  controllers: [TripGrpcController, TripDependenciesController, TripAdminController],
  providers: [
    TripAdminService,
    DresscodeService,
    DresscodeGrpcHandlers,
    DresscodeNotificationContextService,
    TripManagementService,
    PlanPdfService,
    MembershipRepository,
    MemberProfilesService,
    LifecycleFinanceClient,
    LifecycleService,
    FinanceOperationService,
    TripService,
    PlanService,
    PlanConflictsService,
    LocationService,
    PlanItemsService,
    DestinationDraftService,
    TripRecapService,
    DressCodeService,
    DressCodeImageService,
    TripCoverService,
    PlanGrpcHandlers,
    TripAccessService,
    TripPlanAccessService,
    TripInvitationsService,
    TripOutboxService,
    TravelClient,
    DssRouteService,
    RecommendationService,
  ],
})
export class AppModule {}
