import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AutomationV1 } from '@wolfari/contracts/grpc';
import { PriceWatchAccessService } from '../price-watch/price-watch-access.service';
import { NotificationCursor } from './notification.cursor';
import {
  normalizeDeviceToken,
  normalizePlatform,
  normalizePreferenceGroups,
  notificationPageLimit,
  notificationUuid,
  notificationVersion,
  unreadFilter,
} from './notification.domain';
import { notificationFail } from './notification.errors';
import { notificationTarget, type NotificationTarget } from './notification-target';
import {
  NotificationRepository,
  type NotificationPreferenceRecord,
  type NotificationRecord,
} from './notification.repository';

export type NotificationItem = NotificationRecord & { target: NotificationTarget | null };

const MASKED_TITLE = 'Thông báo không còn khả dụng';
const MASKED_BODY = 'Nội dung này không còn khả dụng theo quyền hiện tại.';
const INVITATION_TITLE = 'Lời mời chuyến đi';
const INVITATION_BODY = 'Bạn có lời mời tham gia chuyến đi. Mở để xem và trả lời.';

@Injectable()
export class NotificationService {
  private readonly cursor: NotificationCursor;

  constructor(
    config: ConfigService,
    private readonly access: PriceWatchAccessService,
    private readonly repository: NotificationRepository,
  ) {
    this.cursor = new NotificationCursor(config.get<string>('AUTOMATION_CURSOR_SECRET') ?? '');
  }

  getPreference(request: AutomationV1.GetNotificationPreferencesRequest) {
    return this.repository.getPreference(notificationUuid(request.actor_user_id));
  }

  updatePreference(
    request: AutomationV1.UpdateNotificationPreferencesRequest,
  ): Promise<NotificationPreferenceRecord> {
    if (typeof request.push_enabled !== 'boolean' || typeof request.email_enabled !== 'boolean')
      return notificationFail('VALIDATION_FAILED');
    return this.repository.updatePreference({
      userId: notificationUuid(request.actor_user_id),
      pushEnabled: request.push_enabled,
      emailEnabled: request.email_enabled,
      groupOverrides: normalizePreferenceGroups(request.group_overrides),
      expectedVersion: notificationVersion(request.expected_version),
    });
  }

  registerDevice(request: AutomationV1.RegisterDeviceRequest) {
    return this.repository.registerDevice({
      userId: notificationUuid(request.actor_user_id),
      platform: normalizePlatform(request.platform),
      token: normalizeDeviceToken(request.token),
      sessionFamilyId: notificationUuid(request.session_family_id),
    });
  }

  async deleteDevice(request: AutomationV1.DeleteDeviceRequest): Promise<void> {
    await this.repository.deleteDevice(
      notificationUuid(request.actor_user_id),
      notificationUuid(request.device_id),
    );
  }

  async listNotifications(
    request: AutomationV1.ListNotificationsRequest,
    correlationId: string,
  ): Promise<{ items: NotificationItem[]; next_cursor: string | null; unread_count: number }> {
    const userId = notificationUuid(request.actor_user_id);
    const limit = notificationPageLimit(request.limit);
    const unread = unreadFilter(request.unread);
    const after =
      request.cursor === undefined ? undefined : this.cursor.decode(request.cursor, userId, unread);
    const [rows, unreadCount] = await Promise.all([
      this.repository.listNotifications(userId, unread, limit + 1, after),
      this.repository.unreadCount(userId),
    ]);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const access = await this.tripAccess(items, userId, correlationId);
    return {
      items: items.map((item) => this.project(item, access)),
      unread_count: unreadCount,
      next_cursor:
        rows.length > limit && last
          ? this.cursor.encode({
              scope: 'NOTIFICATIONS',
              user_id: userId,
              unread,
              sort_at: last.created_at,
              id: last.id,
            })
          : null,
    };
  }

  async markRead(
    request: AutomationV1.MarkNotificationReadRequest,
    correlationId: string,
  ): Promise<NotificationItem> {
    const userId = notificationUuid(request.actor_user_id);
    const record = await this.repository.markRead(
      userId,
      notificationUuid(request.notification_id),
    );
    return this.project(record, await this.tripAccess([record], userId, correlationId));
  }

  markAllRead(request: AutomationV1.MarkAllNotificationsReadRequest) {
    return this.repository.markAllRead(
      notificationUuid(request.actor_user_id),
      request.up_to_notification_id === undefined
        ? null
        : notificationUuid(request.up_to_notification_id),
    );
  }

  private project(value: NotificationRecord, access: Map<string, boolean>): NotificationItem {
    const visible = this.safeProjection(value, access);
    return { ...visible, target: notificationTarget(visible) };
  }

  private async tripAccess(
    items: NotificationRecord[],
    userId: string,
    correlationId: string,
  ): Promise<Map<string, boolean>> {
    const tripIds = [...new Set(items.flatMap((item) => (item.trip_id ? [item.trip_id] : [])))];
    const result = new Map<string, boolean>();
    for (let offset = 0; offset < tripIds.length; offset += 8) {
      const batch = tripIds.slice(offset, offset + 8);
      await Promise.all(
        batch.map(async (tripId) => {
          try {
            await this.access.get(tripId, userId, correlationId);
            result.set(tripId, true);
          } catch {
            result.set(tripId, false);
          }
        }),
      );
    }
    return result;
  }

  private safeProjection(
    value: NotificationRecord,
    access: Map<string, boolean>,
  ): NotificationRecord {
    if (!value.trip_id || access.get(value.trip_id) === true) return value;
    // An invitee is not a member yet: keep the invitation visible without revealing the Trip.
    // The app then opens the recipient's pending invitations, which re-checks everything.
    if (value.type === 'TRIP_INVITATION')
      return {
        ...value,
        trip_id: null,
        source_id: null,
        reminder_source_id: null,
        title: INVITATION_TITLE,
        body: INVITATION_BODY,
      };
    return {
      ...value,
      trip_id: null,
      source_id: null,
      reminder_source_id: null,
      title: MASKED_TITLE,
      body: MASKED_BODY,
    };
  }
}
