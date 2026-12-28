import { TripManagementService } from './trip-management.service';
import { DresscodeGrpcHandlers } from './dresscode.grpc';
import { PlanPdfService } from './plan-pdf.service';
import { DressCodeImageService } from './planning/dress-code-image.service';
import { fail } from './trip-common';
import { TripCoverService } from './trip-cover.service';
import { PlanItemsService } from './planning/plan-items.service';
import {
  DestinationDraftService,
  type DestinationDraft,
} from './planning/destination-draft.service';
import { TripRecapService } from './trip-recap.service';
import { DssRouteService } from './planning/dss-route.service';
import { RecommendationService } from './planning/recommendation.service';
import { PlanGrpcHandlers, type PlanReadCall } from './planning/plan.grpc';
import { LocationService } from './planning/location.service';
import { LifecycleService } from './operations/lifecycle.service';
import { MemberProfilesService } from './membership/member-profiles.service';
import { FinanceOperationService } from './operations/finance-operation.service';
import { Controller } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { status } from '@grpc/grpc-js';
import type { Metadata } from '@grpc/grpc-js';
import { RpcException } from '@nestjs/microservices';
import { CommonV1, TripV1 } from '@wolfari/contracts/grpc';
import { TripService, type TripLifecycle, type TripView } from './trip.service';
import {
  authorizeTripCall,
  executeTripCall,
  timestamp,
  protobufTimestamp,
  patchValue,
  tripRequestDeadline,
  type DeadlineCall,
} from './grpc-common';
import type { PlanEditPolicy, PlanPolicyView } from './trip-access.domain';
import { TripAccessService, type AccessContextView } from './trip-access.service';
import { TripInvitationsService } from './trip-invitations.service';
import { TripPlanAccessService } from './trip-plan-access.service';
export { tripGrpcStatus } from './grpc-common';

const lifecycleToProto: Record<TripLifecycle, TripV1.TripLifecycle> = {
  UPCOMING: TripV1.TripLifecycle.TRIP_LIFECYCLE_UPCOMING,
  ONGOING: TripV1.TripLifecycle.TRIP_LIFECYCLE_ONGOING,
  COMPLETED: TripV1.TripLifecycle.TRIP_LIFECYCLE_COMPLETED,
  ARCHIVED: TripV1.TripLifecycle.TRIP_LIFECYCLE_ARCHIVED,
};

const protoToLifecycle: Partial<Record<TripV1.TripLifecycle, TripLifecycle>> = {
  [TripV1.TripLifecycle.TRIP_LIFECYCLE_UPCOMING]: 'UPCOMING',
  [TripV1.TripLifecycle.TRIP_LIFECYCLE_ONGOING]: 'ONGOING',
  [TripV1.TripLifecycle.TRIP_LIFECYCLE_COMPLETED]: 'COMPLETED',
  [TripV1.TripLifecycle.TRIP_LIFECYCLE_ARCHIVED]: 'ARCHIVED',
};

const planPolicy: Record<PlanEditPolicy, CommonV1.PlanPolicy> = {
  OWNER_ONLY: CommonV1.PlanPolicy.PLAN_POLICY_OWNER_ONLY,
  SELECTED_MEMBERS: CommonV1.PlanPolicy.PLAN_POLICY_SELECTED_MEMBERS,
  ALL_MEMBERS: CommonV1.PlanPolicy.PLAN_POLICY_ALL_MEMBERS,
};

const protoToPlanPolicy: Partial<Record<CommonV1.PlanPolicy, PlanEditPolicy>> = {
  [CommonV1.PlanPolicy.PLAN_POLICY_OWNER_ONLY]: 'OWNER_ONLY',
  [CommonV1.PlanPolicy.PLAN_POLICY_SELECTED_MEMBERS]: 'SELECTED_MEMBERS',
  [CommonV1.PlanPolicy.PLAN_POLICY_ALL_MEMBERS]: 'ALL_MEMBERS',
};

function protobufTrip(value: TripView): TripV1.Trip {
  return {
    id: value.id,
    name: value.name,
    description: value.description ?? undefined,
    start_at: protobufTimestamp(value.start_at),
    end_at: protobufTimestamp(value.end_at),
    timezone: value.timezone,
    lifecycle: lifecycleToProto[value.lifecycle],
    archived_at: value.archived_at === null ? undefined : protobufTimestamp(value.archived_at),
    public_description: value.public_description ?? undefined,
    plan_edit_policy: planPolicy[value.plan_edit_policy],
    plan_version: value.plan_version,
    membership_revision: value.membership_revision,
    export_revision: value.export_revision,
    current_membership: {
      id: value.current_membership.id,
      trip_id: value.current_membership.trip_id,
      user_id: value.current_membership.user_id,
      role:
        value.current_membership.role === 'OWNER'
          ? CommonV1.MembershipRole.MEMBERSHIP_ROLE_OWNER
          : CommonV1.MembershipRole.MEMBERSHIP_ROLE_MEMBER,
      joined_at: protobufTimestamp(value.current_membership.joined_at),
      left_at:
        value.current_membership.left_at === null
          ? undefined
          : protobufTimestamp(value.current_membership.left_at),
    },
    permissions: {
      can_read: value.permissions.includes('TRIP_VIEW'),
      can_update: value.permissions.includes('TRIP_UPDATE_METADATA'),
      can_invite: value.permissions.includes('TRIP_INVITE'),
      can_edit_plan: value.permissions.includes('TRIP_EDIT_PLAN'),
    },
    budget_amount: value.budget_amount ?? undefined,
    cover_image_available: value.cover_image_available,
  };
}

function protobufDraft(value: DestinationDraft): TripV1.DestinationDraft {
  return {
    names: value.names,
    version: value.version,
    updated_at: value.updated_at === null ? undefined : protobufTimestamp(value.updated_at),
  };
}

function protobufPlanPolicy(value: PlanPolicyView): TripV1.PlanPolicySettings {
  return {
    policy: planPolicy[value.policy],
    editor_member_ids: value.editor_member_ids,
    membership_revision: value.membership_revision,
  };
}

function protobufAccessContext(value: AccessContextView): CommonV1.AccessContext {
  return {
    trip_id: value.trip_id,
    membership: {
      id: value.membership.id,
      trip_id: value.membership.trip_id,
      user_id: value.membership.user_id,
      role:
        value.membership.role === 'OWNER'
          ? CommonV1.MembershipRole.MEMBERSHIP_ROLE_OWNER
          : CommonV1.MembershipRole.MEMBERSHIP_ROLE_MEMBER,
      joined_at: protobufTimestamp(value.membership.joined_at),
      left_at:
        value.membership.left_at === null ? undefined : protobufTimestamp(value.membership.left_at),
    },
    policy: planPolicy[value.policy],
    trip_state:
      value.trip_state === 'ACTIVE'
        ? CommonV1.TripState.TRIP_STATE_ACTIVE
        : CommonV1.TripState.TRIP_STATE_ARCHIVED,
    revisions: value.revisions,
    allowed: value.allowed,
    permissions: value.permissions,
    can_read_trip: value.can_read_trip,
    can_update_trip_metadata: value.can_update_trip_metadata,
    can_edit_plan: value.can_edit_plan,
  };
}

@Controller()
@TripV1.TripServiceControllerMethods()
export class TripGrpcController implements TripV1.TripServiceController {
  constructor(
    private readonly trips: TripService,
    private readonly plans: PlanGrpcHandlers,
    private readonly access: TripAccessService,
    private readonly planAccess: TripPlanAccessService,
    private readonly config: ConfigService,
    private readonly invitations: TripInvitationsService,
    private readonly lifecycle: LifecycleService,
    private readonly financeOperations: FinanceOperationService,
    private readonly memberProfiles: MemberProfilesService,
    private readonly locations: LocationService,
    private readonly planItems?: PlanItemsService,
    private readonly management?: TripManagementService,
    private readonly pdf?: PlanPdfService,
    private readonly dressImages?: DressCodeImageService,
    private readonly covers?: TripCoverService,
    private readonly recommendations?: RecommendationService,
    private readonly dss?: DssRouteService,
    private readonly dresscodeHandlers?: DresscodeGrpcHandlers,
    private readonly drafts?: DestinationDraftService,
    private readonly recaps?: TripRecapService,
  ) {}

  executeDresscode(
    request: TripV1.ExecuteDresscodeRequest,
    metadata?: Metadata,
  ): Promise<TripV1.ExecuteDresscodeResponse> {
    if (!this.dresscodeHandlers)
      return this.execute(async () => {
        throw new Error('Dresscode service unavailable');
      });
    return this.dresscodeHandlers.execute(request, metadata);
  }

  getDresscodeNotificationContext(
    request: TripV1.GetDresscodeNotificationContextRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetDresscodeNotificationContextResponse> {
    if (!this.dresscodeHandlers)
      return this.execute(async () => {
        throw new Error('Dresscode service unavailable');
      });
    return this.dresscodeHandlers.notificationContext(request, metadata);
  }

  saveSelectedLocation(request: TripV1.SaveSelectedLocationRequest, metadata?: Metadata) {
    const id = this.authorize('SaveSelectedLocation', metadata);
    return this.execute(() => this.locations.mutate(request, false, id));
  }
  reorderSelectedLocations(request: TripV1.ReorderSelectedLocationsRequest, metadata?: Metadata) {
    const id = this.authorize('ReorderSelectedLocations', metadata);
    return this.execute(() => this.locations.reorder(request, id));
  }

  deleteSelectedLocation(request: TripV1.DeleteSelectedLocationRequest, metadata?: Metadata) {
    const id = this.authorize('DeleteSelectedLocation', metadata);
    return this.execute(() => this.locations.mutate(request, true, id));
  }

  private authorize(method: string, metadata?: Metadata): string {
    return authorizeTripCall(this.config, method, metadata);
  }

  private execute<T>(work: () => Promise<T>): Promise<T> {
    return executeTripCall(work);
  }

  createTrip(
    request: TripV1.CreateTripRequest,
    metadata?: Metadata,
  ): Promise<TripV1.CreateTripResponse> {
    const correlationId = this.authorize('CreateTrip', metadata);
    return this.execute(async () => ({
      trip: protobufTrip(
        await this.trips.create({
          actorUserId: request.actor_user_id,
          operationId: request.operation_id,
          name: request.name,
          description: request.description,
          startAt: timestamp(request.start_at),
          endAt: timestamp(request.end_at),
          timezone: request.timezone,
          budgetAmount: request.budget_amount,
          pendingDestinations: request.pending_destinations,
          correlationId,
        }),
      ),
    }));
  }

  listTrips(
    request: TripV1.ListTripsRequest,
    metadata?: Metadata,
  ): Promise<TripV1.ListTripsResponse> {
    this.authorize('ListTrips', metadata);
    return this.execute(async () => {
      const lifecycle =
        request.lifecycle === undefined
          ? undefined
          : (protoToLifecycle[request.lifecycle] ?? request.lifecycle);
      const result = await this.trips.list({
        actorUserId: request.actor_user_id,
        limit: request.limit,
        cursor: request.cursor,
        lifecycle,
        overlapsFrom: request.overlaps_from,
        overlapsTo: request.overlaps_to,
      });
      return {
        items: result.items.map(protobufTrip),
        next_cursor: result.next_cursor ?? undefined,
      };
    });
  }

  getTrip(request: TripV1.GetTripRequest, metadata?: Metadata): Promise<TripV1.GetTripResponse> {
    this.authorize('GetTrip', metadata);
    return this.execute(async () => ({
      trip: protobufTrip(await this.trips.get(request.actor_user_id, request.trip_id)),
    }));
  }

  updateTrip(
    request: TripV1.UpdateTripRequest,
    metadata?: Metadata,
  ): Promise<TripV1.UpdateTripResponse> {
    const correlationId = this.authorize('UpdateTrip', metadata);
    return this.execute(async () => {
      const fields: Record<string, unknown> = {};
      if (request.name !== undefined) fields.name = request.name;
      if (request.description !== undefined) fields.description = patchValue(request.description);
      if (request.public_description !== undefined) {
        fields.public_description = patchValue(request.public_description);
      }
      if (request.start_at !== undefined) fields.start_at = timestamp(request.start_at);
      if (request.end_at !== undefined) fields.end_at = timestamp(request.end_at);
      if (request.timezone !== undefined) fields.timezone = request.timezone;
      if (request.budget_amount !== undefined)
        fields.budget_amount = patchValue(request.budget_amount);
      return {
        trip: protobufTrip(
          await this.trips.update({
            actorUserId: request.actor_user_id,
            operationId: request.operation_id,
            tripId: request.trip_id,
            expectedPlanVersion: request.expected_plan_version,
            expectedExportRevision: request.expected_export_revision,
            fields,
            correlationId,
          }),
        ),
      };
    });
  }

  mutatePlanItem(
    request: TripV1.MutatePlanItemRequest,
    metadata?: Metadata,
  ): Promise<TripV1.MutatePlanItemResponse> {
    const correlation = this.authorize('MutatePlanItem', metadata);
    return this.execute(async () => {
      if (!this.planItems) throw new Error('Plan collection service missing');
      const result = await this.planItems.mutate(request, correlation);
      return {
        version: result.version,
        item_json: result.item ? JSON.stringify(result.item) : undefined,
        reopened: result.reopened,
      };
    });
  }

  createPackingItems(
    request: TripV1.CreatePackingItemsRequest,
    metadata?: Metadata,
  ): Promise<TripV1.CreatePackingItemsResponse> {
    const correlation = this.authorize('CreatePackingItems', metadata);
    return this.execute(async () => {
      if (!this.planItems) throw new Error('Plan collection service missing');
      const result = await this.planItems.createPackingItems(request, correlation);
      return { version: result.version, items_json: JSON.stringify(result.items) };
    });
  }

  getDestinationDraft(
    request: TripV1.GetDestinationDraftRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetDestinationDraftResponse> {
    this.authorize('GetDestinationDraft', metadata);
    return this.execute(async () => {
      if (!this.drafts) throw new Error('Destination draft service missing');
      return { draft: protobufDraft(await this.drafts.get(request)) };
    });
  }

  saveDestinationDraft(
    request: TripV1.SaveDestinationDraftRequest,
    metadata?: Metadata,
  ): Promise<TripV1.SaveDestinationDraftResponse> {
    this.authorize('SaveDestinationDraft', metadata);
    return this.execute(async () => {
      if (!this.drafts) throw new Error('Destination draft service missing');
      // Protobuf omits zero and the empty list, which here mean "first save" and "clear".
      const draft = await this.drafts.save({
        ...request,
        expected_version: request.expected_version ?? 0,
        names: request.names ?? [],
      });
      return { draft: protobufDraft(draft) };
    });
  }

  getTripRecap(
    request: TripV1.GetTripRecapRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetTripRecapResponse> {
    this.authorize('GetTripRecap', metadata);
    return this.execute(async () => {
      if (!this.recaps) throw new Error('Trip recap service missing');
      const recap = await this.recaps.recap(request);
      return {
        ...recap,
        trip_id: request.trip_id,
        activities_confirmed: recap.activities_confirmed ?? undefined,
        places_confirmed: recap.places_confirmed ?? undefined,
        packing_confirmed: recap.packing_confirmed ?? undefined,
      };
    });
  }

  getTripStats(
    request: TripV1.GetTripStatsRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetTripStatsResponse> {
    this.authorize('GetTripStats', metadata);
    return this.execute(async () => {
      if (!this.recaps) throw new Error('Trip recap service missing');
      return this.recaps.stats(request);
    });
  }

  previewRecommendation(
    request: TripV1.PreviewRecommendationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.PreviewRecommendationResponse> {
    const correlation = this.authorize('PreviewRecommendation', metadata);
    return this.execute(async () => {
      if (!this.recommendations) throw Error('Recommendations unavailable');
      return {
        recommendation_json: JSON.stringify(
          await this.recommendations.preview(request, correlation),
        ),
      };
    });
  }
  private dssRequest(
    method: 'PreviewRouteOrder' | 'ValidateSchedule',
    request: { actor_user_id?: string; trip_id?: string; request_json?: string },
    metadata?: Metadata,
    call?: DeadlineCall & {
      once?(event: 'cancelled', callback: () => void): unknown;
      removeListener?(event: 'cancelled', callback: () => void): unknown;
      cancelled?: boolean;
    },
  ) {
    const correlation = this.authorize(method, metadata);
    return this.execute(async () => {
      if (!this.dss) throw Error('DSS unavailable');
      const controller = new AbortController(),
        cancel = () => controller.abort();
      call?.once?.('cancelled', cancel);
      if (call?.cancelled) cancel();
      const deadline = Math.min(
        Date.now() + 8000,
        call ? Number(call.getDeadline()) - 100 : Infinity,
      );
      try {
        const result =
          method === 'PreviewRouteOrder'
            ? await this.dss.preview(request, correlation, deadline, controller.signal)
            : await this.dss.validate(request, correlation, deadline, controller.signal);
        return { result_json: JSON.stringify(result) };
      } finally {
        call?.removeListener?.('cancelled', cancel);
      }
    });
  }
  previewRouteOrder(
    request: { actor_user_id?: string; trip_id?: string; request_json?: string },
    metadata?: Metadata,
    call?: DeadlineCall,
  ) {
    return this.dssRequest('PreviewRouteOrder', request, metadata, call);
  }
  validateSchedule(
    request: { actor_user_id?: string; trip_id?: string; request_json?: string },
    metadata?: Metadata,
    call?: DeadlineCall,
  ) {
    return this.dssRequest('ValidateSchedule', request, metadata, call);
  }
  applyRecommendation(
    request: TripV1.ApplyRecommendationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.ApplyRecommendationResponse> {
    const correlation = this.authorize('ApplyRecommendation', metadata);
    return this.execute(async () => {
      if (!this.recommendations) throw Error('Recommendations unavailable');
      return {
        recommendation_json: JSON.stringify(await this.recommendations.apply(request, correlation)),
      };
    });
  }
  ignoreRecommendation(
    request: TripV1.IgnoreRecommendationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.IgnoreRecommendationResponse> {
    this.authorize('IgnoreRecommendation', metadata);
    return this.execute(async () => {
      if (!this.recommendations) throw Error('Recommendations unavailable');
      return { recommendation_json: JSON.stringify(await this.recommendations.ignore(request)) };
    });
  }
  undoRecommendation(
    request: TripV1.UndoRecommendationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.UndoRecommendationResponse> {
    const correlation = this.authorize('UndoRecommendation', metadata);
    return this.execute(async () => {
      if (!this.dss) throw Error('DSS unavailable');
      return { recommendation_json: JSON.stringify(await this.dss.undo(request, correlation)) };
    });
  }

  manageTrip(request: TripV1.ManageTripRequest, metadata?: Metadata) {
    const correlation = this.authorize('ManageTrip', metadata);
    return this.execute(async () => {
      if (!this.management) throw Error('Trip management unavailable');
      return { result_json: JSON.stringify(await this.management.execute(request, correlation)) };
    });
  }

  exportPlanPdf(request: TripV1.ExportPlanPdfRequest, metadata?: Metadata) {
    const correlation = this.authorize('ExportPlanPdf', metadata);
    return this.execute(async () => {
      if (!this.pdf) throw Error('PDF unavailable');
      return this.pdf.export(request, correlation);
    });
  }

  getPlan(request: TripV1.GetPlanRequest, metadata?: Metadata) {
    return this.plans.getPlan(request, metadata);
  }

  getPlanConflicts(
    request: TripV1.GetPlanConflictsRequest,
    metadata?: Metadata,
    call?: PlanReadCall,
  ) {
    return this.plans.getPlanConflicts(request, metadata, call);
  }

  createActivity(request: TripV1.CreateActivityRequest, metadata?: Metadata) {
    return this.plans.createActivity(request, metadata);
  }

  updateActivity(request: TripV1.UpdateActivityRequest, metadata?: Metadata) {
    return this.plans.updateActivity(request, metadata);
  }

  deleteActivity(request: TripV1.DeleteActivityRequest, metadata?: Metadata) {
    return this.plans.deleteActivity(request, metadata);
  }

  reorderActivities(request: TripV1.ReorderActivitiesRequest, metadata?: Metadata) {
    return this.plans.reorderActivities(request, metadata);
  }

  setActivityCompletion(request: TripV1.SetActivityCompletionRequest, metadata?: Metadata) {
    return this.plans.setActivityCompletion(request, metadata);
  }

  createDressCode(request: TripV1.CreateDressCodeRequest, metadata?: Metadata) {
    return this.plans.createDressCode(request, metadata);
  }

  updateDressCode(request: TripV1.UpdateDressCodeRequest, metadata?: Metadata) {
    return this.plans.updateDressCode(request, metadata);
  }

  deleteDressCode(request: TripV1.DeleteDressCodeRequest, metadata?: Metadata) {
    return this.plans.deleteDressCode(request, metadata);
  }

  private unimplemented(): never {
    throw new RpcException({ code: status.UNIMPLEMENTED, message: 'RPC is not implemented' });
  }

  getAccessContext(
    request: TripV1.GetAccessContextRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetAccessContextResponse> {
    this.authorize('GetAccessContext', metadata);
    return this.execute(async () => {
      const context = await this.access.getContext({
        tripId: request.trip_id,
        userId: request.user_id,
        action: request.action,
      });
      return {
        context: protobufAccessContext(context),
        finance_closure_locked: context.finance_closure_locked,
        // Only Finance evaluates member rules on a read; other callers do not need the roster.
        ...(metadata?.get('x-caller-service')[0] === 'Finance'
          ? await this.lifecycle.roster(context.trip_id)
          : {}),
      };
    });
  }

  getPlanPolicy(
    request: TripV1.GetPlanPolicyRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetPlanPolicyResponse> {
    this.authorize('GetPlanPolicy', metadata);
    return this.execute(async () => ({
      plan_policy: protobufPlanPolicy(
        await this.planAccess.getPolicy(request.actor_user_id, request.trip_id),
      ),
    }));
  }

  updatePlanPolicy(
    request: TripV1.UpdatePlanPolicyRequest,
    metadata?: Metadata,
  ): Promise<TripV1.UpdatePlanPolicyResponse> {
    const correlationId = this.authorize('UpdatePlanPolicy', metadata);
    return this.execute(async () => ({
      plan_policy: protobufPlanPolicy(
        await this.planAccess.updatePolicy({
          operationId: request.operation_id,
          actorUserId: request.actor_user_id,
          tripId: request.trip_id,
          policy: protoToPlanPolicy[request.policy!],
          editorMemberIds: request.editor_member_ids ?? [],
          expectedMembershipRevision: request.expected_membership_revision,
          correlationId,
        }),
      ),
    }));
  }

  beginFinanceOperation(
    request: TripV1.BeginFinanceOperationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.BeginFinanceOperationResponse> {
    const correlation = this.authorize('BeginFinanceOperation', metadata);
    return this.execute(() => this.financeOperations.begin(request, correlation));
  }

  completeOperation(
    request: TripV1.CompleteOperationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.CompleteOperationResponse> {
    this.authorize('CompleteOperation', metadata);
    return this.execute(async () => ({
      operation: await this.financeOperations.complete(request),
    }));
  }

  getOperationResult(
    request: TripV1.GetOperationResultRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetOperationResultResponse> {
    this.authorize('GetOperationResult', metadata);
    return this.execute(async () => ({
      operation:
        (await this.management?.operationResult(request.operation_id, request.actor_user_id)) ??
        (await this.financeOperations.getOperation(request.operation_id, request.actor_user_id)) ??
        (await this.lifecycle.getOperation(request.operation_id, request.actor_user_id)),
    }));
  }

  getMemberAvatar(
    request: TripV1.GetMemberAvatarRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.GetMemberAvatarResponse> {
    const correlation = this.authorize('GetMemberAvatar', metadata);
    return this.execute(() => this.memberProfiles.avatar(request, correlation, tripRequestDeadline(call)));
  }

  listMembers(
    request: TripV1.ListMembersRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.ListMembersResponse> {
    const correlation = this.authorize('ListMembers', metadata);
    const deadline = tripRequestDeadline(call);
    return this.execute(() => this.memberProfiles.list(request, correlation, deadline));
  }

  leaveTrip(
    request: TripV1.LeaveTripRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.LeaveTripResponse> {
    const correlation = this.authorize('LeaveTrip', metadata);
    return this.execute(async () => ({
      operation: await this.lifecycle.execute(
        { ...request },
        'LEAVE_MEMBER',
        correlation,
        tripRequestDeadline(call),
      ),
    }));
  }

  previewMemberDeparture(
    request: TripV1.PreviewMemberDepartureRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.PreviewMemberDepartureResponse> {
    const correlation = this.authorize('PreviewMemberDeparture', metadata);
    return this.execute(() =>
      this.lifecycle.preview(request, correlation, tripRequestDeadline(call)),
    );
  }

  removeMember(
    request: TripV1.RemoveMemberRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.RemoveMemberResponse> {
    const correlation = this.authorize('RemoveMember', metadata);
    return this.execute(async () => ({
      operation: await this.lifecycle.execute(
        { ...request },
        'REMOVE_MEMBER',
        correlation,
        tripRequestDeadline(call),
      ),
    }));
  }

  getAutomationContext(request: TripV1.GetAutomationContextRequest, metadata?: Metadata) {
    this.authorize('GetAutomationContext', metadata);
    return this.execute(async () => {
      if (!this.management) throw Error('Reminder context unavailable');
      return this.management.reminderContext(request);
    });
  }

  getInvitationDelivery(
    request: TripV1.GetInvitationDeliveryRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.GetInvitationDeliveryResponse> {
    const correlation = this.authorize('GetInvitationDelivery', metadata);
    return this.execute(() =>
      this.invitations.delivery(request, correlation, tripRequestDeadline(call)),
    );
  }
  acknowledgeInvitationDelivery(
    request: TripV1.AcknowledgeInvitationDeliveryRequest,
    metadata?: Metadata,
  ): Promise<TripV1.AcknowledgeInvitationDeliveryResponse> {
    this.authorize('AcknowledgeInvitationDelivery', metadata);
    return this.execute(() => this.invitations.acknowledge(request));
  }
  createInvitation(
    request: TripV1.CreateInvitationRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.CreateInvitationResponse> {
    const correlation = this.authorize('CreateInvitation', metadata);
    return this.execute(() =>
      this.invitations.create(request, correlation, tripRequestDeadline(call)),
    );
  }
  getInvitationTicket(
    request: TripV1.GetInvitationTicketRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetInvitationTicketResponse> {
    this.authorize('GetInvitationTicket', metadata);
    return this.execute(() => this.invitations.ticket(request));
  }
  listInvitations(
    request: TripV1.ListInvitationsRequest,
    metadata?: Metadata,
  ): Promise<TripV1.ListInvitationsResponse> {
    const correlation = this.authorize('ListInvitations', metadata);
    return this.execute(() => this.invitations.list(request, correlation));
  }
  listMyInvitations(
    request: TripV1.ListMyInvitationsRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.ListMyInvitationsResponse> {
    const correlation = this.authorize('ListMyInvitations', metadata);
    return this.execute(() =>
      this.invitations.listMine(request, correlation, tripRequestDeadline(call)),
    );
  }
  previewInvitation(
    request: TripV1.PreviewInvitationRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.PreviewInvitationResponse> {
    const correlation = this.authorize('PreviewInvitation', metadata);
    return this.execute(
      async () =>
        (await this.invitations.tokenCommand(
          request,
          correlation,
          'PREVIEW_INVITATION',
          tripRequestDeadline(call),
        )) as TripV1.PreviewInvitationResponse,
    );
  }
  acceptInvitation(
    request: TripV1.AcceptInvitationRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.AcceptInvitationResponse> {
    const correlation = this.authorize('AcceptInvitation', metadata);
    return this.execute(
      async () =>
        (await this.invitations.tokenCommand(
          request,
          correlation,
          'ACCEPT_INVITATION',
          tripRequestDeadline(call),
        )) as TripV1.AcceptInvitationResponse,
    );
  }
  declineInvitation(
    request: TripV1.DeclineInvitationRequest,
    metadata?: Metadata,
    call?: DeadlineCall,
  ): Promise<TripV1.DeclineInvitationResponse> {
    const correlation = this.authorize('DeclineInvitation', metadata);
    return this.execute(
      async () =>
        (await this.invitations.tokenCommand(
          request,
          correlation,
          'DECLINE_INVITATION',
          tripRequestDeadline(call),
        )) as TripV1.DeclineInvitationResponse,
    );
  }
  revokeInvitation(
    request: TripV1.RevokeInvitationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.RevokeInvitationResponse> {
    const correlation = this.authorize('RevokeInvitation', metadata);
    return this.execute(() =>
      this.invitations.versionCommand(request, correlation, 'REVOKE_INVITATION'),
    );
  }
  resendInvitation(
    request: TripV1.ResendInvitationRequest,
    metadata?: Metadata,
  ): Promise<TripV1.ResendInvitationResponse> {
    const correlation = this.authorize('ResendInvitation', metadata);
    return this.execute(() =>
      this.invitations.versionCommand(request, correlation, 'RESEND_INVITATION'),
    );
  }

  uploadDressCodeImage(
    request: TripV1.UploadDressCodeImageRequest,
    metadata?: Metadata,
  ): Promise<TripV1.UploadDressCodeImageResponse> {
    this.authorize('UploadDressCodeImage', metadata);
    return this.execute(async () => {
      if (!this.dressImages) throw Error('Image service unavailable');
      if (request.schema_version === 2)
        return this.dressImages.uploadMedia(
          request.trip_id ?? '',
          request.actor_user_id ?? '',
          request.content ?? new Uint8Array(),
          request.mime_type ?? '',
        );
      if (
        request.schema_version !== undefined &&
        request.schema_version !== 0 &&
        request.schema_version !== 1
      )
        return fail('VALIDATION_FAILED', 400);
      return this.dressImages.upload(
        request.trip_id ?? '',
        request.actor_user_id ?? '',
        request.content ?? new Uint8Array(),
        request.mime_type ?? '',
      );
    });
  }
  getDressCodeImage(
    request: TripV1.GetDressCodeImageRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetDressCodeImageResponse> {
    this.authorize('GetDressCodeImage', metadata);
    return this.execute(async () => {
      if (!this.dressImages) throw Error('Image service unavailable');
      if (request.media_id) {
        if (request.dress_code_id || request.proposal_id) return fail('VALIDATION_FAILED', 400);
        return this.dressImages.downloadMedia(
          request.trip_id ?? '',
          request.actor_user_id ?? '',
          request.media_id,
        );
      }
      return this.dressImages.download(
        request.trip_id ?? '',
        request.actor_user_id ?? '',
        request.dress_code_id ?? '',
        request.proposal_id,
      );
    });
  }
  uploadTripCover(
    request: TripV1.UploadTripCoverRequest,
    metadata?: Metadata,
  ): Promise<TripV1.UploadTripCoverResponse> {
    this.authorize('UploadTripCover', metadata);
    return this.execute(async () => {
      if (!this.covers) throw Error('Cover service unavailable');
      await this.covers.upload(
        request.trip_id ?? '',
        request.actor_user_id ?? '',
        request.content ?? new Uint8Array(),
        request.mime_type ?? '',
      );
      return { trip: protobufTrip(await this.trips.get(request.actor_user_id, request.trip_id)) };
    });
  }
  getTripCover(
    request: TripV1.GetTripCoverRequest,
    metadata?: Metadata,
  ): Promise<TripV1.GetTripCoverResponse> {
    this.authorize('GetTripCover', metadata);
    return this.execute(async () => {
      if (!this.covers) throw Error('Cover service unavailable');
      return this.covers.download(request.trip_id ?? '', request.actor_user_id ?? '');
    });
  }
  deleteTripCover(
    request: TripV1.DeleteTripCoverRequest,
    metadata?: Metadata,
  ): Promise<TripV1.DeleteTripCoverResponse> {
    this.authorize('DeleteTripCover', metadata);
    return this.execute(async () => {
      if (!this.covers) throw Error('Cover service unavailable');
      await this.covers.remove(request.trip_id ?? '', request.actor_user_id ?? '');
      return { trip: protobufTrip(await this.trips.get(request.actor_user_id, request.trip_id)) };
    });
  }
  getExportWorkerContext(): TripV1.GetExportWorkerContextResponse {
    return this.unimplemented();
  }
}
