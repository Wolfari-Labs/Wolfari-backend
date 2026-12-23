import { DeliveryContextClient } from './delivery/delivery-context.client';
import { ReminderService } from './delivery/reminder.service';
import { PushDeliveryService } from './delivery/push-delivery.service';
import { AutomationAdminController, AutomationAdminService } from './admin.controller';
import { Module } from '@nestjs/common';
import { InfrastructureModule } from '@wolfari/common';
import { DatabaseModule } from '@wolfari/database';
import { NotificationRepository } from './notification/notification.repository';
import { NotificationService } from './notification/notification.service';
import { AccountEmailDependenciesController, AccountEmailService } from './account-email.service';
import {
  InvitationDeliveryService,
  InvitationDependenciesController,
} from './invitation-delivery.service';
import { PriceWatchAccessService } from './price-watch/price-watch-access.service';
import { PriceWatchGrpcController } from './price-watch/price-watch.grpc';
import { MockFlightPriceProvider } from './price-watch/price-watch-provider';
import {
  ConfiguredFlightPriceProvider,
  FLIGHT_PRICE_PROVIDER,
} from './price-watch/travelpayouts.provider';
import { PriceAlertRepository } from './price-watch/price-alert.repository';
import { PriceAlertService } from './price-watch/price-alert.service';
import { PriceWatchRepository } from './price-watch/price-watch.repository';
import { PriceWatchService } from './price-watch/price-watch.service';
import { PriceWatchWorkerRepository } from './price-watch/price-watch-worker.repository';
import { PriceWatchWorkerService } from './price-watch/price-watch-worker.service';
import { PriceWatchLifecycleConsumer } from './price-watch/price-watch-lifecycle.consumer';
import { PriceWatchLifecycleRepository } from './price-watch/price-watch-lifecycle.repository';
import { FinanceNotificationClient } from './finance-notification/finance-notification.client';
import { FinanceNotificationRepository } from './finance-notification/finance-notification.repository';
import { FinanceNotificationService } from './finance-notification/finance-notification.service';
import { FinanceNotificationConsumer } from './finance-notification/finance-notification.consumer';
import { FinanceReminderService } from './finance-notification/finance-reminder.service';
import { DresscodeNotificationClient } from './dresscode-notification/dresscode-notification.client';
import { DresscodeNotificationConsumer } from './dresscode-notification/dresscode-notification.consumer';
import { DresscodeNotificationRepository } from './dresscode-notification/dresscode-notification.repository';
import { DresscodeNotificationService } from './dresscode-notification/dresscode-notification.service';

@Module({
  imports: [
    InfrastructureModule.forApp('automation-service'),
    DatabaseModule.forService('automation'),
  ],
  controllers: [
    AccountEmailDependenciesController,
    InvitationDependenciesController,
    PriceWatchGrpcController,
    AutomationAdminController,
  ],
  providers: [
    AutomationAdminService,
    DresscodeNotificationClient,
    DresscodeNotificationConsumer,
    DresscodeNotificationRepository,
    DresscodeNotificationService,
    DeliveryContextClient,
    ReminderService,
    PushDeliveryService,
    FinanceNotificationClient,
    FinanceNotificationRepository,
    FinanceNotificationService,
    FinanceNotificationConsumer,
    FinanceReminderService,
    AccountEmailService,
    InvitationDeliveryService,
    NotificationRepository,
    NotificationService,
    PriceWatchAccessService,
    PriceAlertRepository,
    PriceAlertService,
    PriceWatchLifecycleRepository,
    PriceWatchLifecycleConsumer,
    MockFlightPriceProvider,
    ConfiguredFlightPriceProvider,
    { provide: FLIGHT_PRICE_PROVIDER, useExisting: ConfiguredFlightPriceProvider },
    PriceWatchRepository,
    PriceWatchService,
    PriceWatchWorkerRepository,
    PriceWatchWorkerService,
  ],
})
export class AppModule {}
