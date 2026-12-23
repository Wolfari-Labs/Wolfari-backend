import {
  internalNetworkModeFor,
  isInternalGrpcTarget,
  productionTransportBlockedFor,
} from '@wolfari/common';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommonV1, type FinanceV1, type TripV1 } from '@wolfari/contracts/grpc';
import { TripAccessClient } from '@wolfari/contracts/trip-client';
import { FundRepository } from '../repositories/fund.repository';
import { ViewerStateRepository, type Viewer } from '../repositories/viewer-state.repository';
import { PaymentDestinationQueryRepository } from '../repositories/payment-destination-query.repository';
import { destinationResponse, fundResponse } from '../projections/fund-response';
import { FinanceReadError, readUuid } from '../finance.errors';
import {
  LedgerRepository,
  LedgerCursorInputError,
  LedgerLimitInputError,
} from '../repositories/ledger.repository';
import { ledgerResponse } from '../projections/ledger-response';

@Injectable()
export class FinanceTripAccess implements OnApplicationShutdown {
  private client?: TripAccessClient;
  constructor(private readonly config: ConfigService) {}
  getAccessContext(request: TripV1.GetAccessContextRequest, correlation: string, deadline: number) {
    if (!this.client) {
      const target = this.config.get<string>('TRIP_GRPC_TARGET') ?? '';
      const secret = this.config.get<string>('FINANCE_TRIP_SECRET') ?? '';
      if (
        !isInternalGrpcTarget(target, internalNetworkModeFor(this.config)) ||
        secret.length < 32 ||
        productionTransportBlockedFor(this.config)
      )
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      this.client = new TripAccessClient(target, 'Finance', secret);
    }
    return this.client.getAccessContext(request, correlation, deadline);
  }
  onApplicationShutdown() {
    this.client?.close();
  }
}

@Injectable()
export class FundQueryService {
  constructor(
    @Inject(FundRepository)
    private readonly funds: Pick<FundRepository, 'findScopeById' | 'findSummaryByTripId'>,
    @Inject(PaymentDestinationQueryRepository)
    private readonly destinations: Pick<PaymentDestinationQueryRepository, 'listByFund'>,
    @Inject(FinanceTripAccess) private readonly trip: Pick<FinanceTripAccess, 'getAccessContext'>,
    @Inject(LedgerRepository) private readonly ledger: Pick<LedgerRepository, 'listByFundId'>,
    @Inject(ViewerStateRepository) private readonly states: Pick<ViewerStateRepository, 'fund'>,
  ) {}

  private async access(
    tripId: string,
    actor: string,
    correlation: string,
    deadline: number,
    upload = false,
    instruction = false,
  ) {
    return (await this.context(tripId, actor, correlation, deadline, upload, instruction)).role;
  }

  private async context(
    tripId: string,
    actor: string,
    correlation: string,
    deadline: number,
    upload = false,
    instruction = false,
  ) {
    let response: TripV1.GetAccessContextResponse;
    try {
      if (Date.now() >= deadline) throw new Error('Expired');
      response = await this.trip.getAccessContext(
        { trip_id: tripId, user_id: actor, action: 'TRIP_VIEW' },
        correlation,
        deadline,
      );
    } catch (error) {
      // Only trusted domain envelopes represent user denial; raw caller/transport errors are unavailable.
      try {
        const details = (error as { details?: string }).details;
        const domain: unknown = details ? JSON.parse(details) : null;
        if (
          domain &&
          typeof domain === 'object' &&
          'code' in domain &&
          (domain.code === 'RESOURCE_NOT_FOUND' || domain.code === 'PERMISSION_DENIED')
        )
          throw new FinanceReadError('RESOURCE_NOT_FOUND');
      } catch (parsed) {
        if (parsed instanceof FinanceReadError) throw parsed;
      }
      throw new FinanceReadError('SERVICE_UNAVAILABLE');
    }
    if (Date.now() >= deadline) throw new FinanceReadError('SERVICE_UNAVAILABLE');
    const ctx = response.context;
    const membership = ctx?.membership;
    if (
      !ctx ||
      !membership ||
      ctx.trip_id !== tripId ||
      membership.trip_id !== tripId ||
      membership.user_id !== actor ||
      membership.role === undefined ||
      ctx.trip_state === undefined ||
      ![
        CommonV1.MembershipRole.MEMBERSHIP_ROLE_OWNER,
        CommonV1.MembershipRole.MEMBERSHIP_ROLE_MEMBER,
      ].includes(membership.role) ||
      ![CommonV1.TripState.TRIP_STATE_ACTIVE, CommonV1.TripState.TRIP_STATE_ARCHIVED].includes(
        ctx.trip_state,
      )
    )
      throw new FinanceReadError('SERVICE_UNAVAILABLE');
    if (ctx.allowed !== true || ctx.can_read_trip !== true || membership.left_at)
      throw new FinanceReadError('RESOURCE_NOT_FOUND');
    if (upload && ctx.trip_state !== CommonV1.TripState.TRIP_STATE_ACTIVE)
      throw new FinanceReadError('STATE_CONFLICT');
    if (instruction) {
      if (typeof response.finance_closure_locked !== 'boolean')
        throw new FinanceReadError('SERVICE_UNAVAILABLE');
      if (response.finance_closure_locked)
        throw new FinanceReadError('STATE_CONFLICT', 'CLOSURE_PENDING');
    }
    const owner = response.owner_user_id,
      active = response.active_user_ids;
    const viewer: Viewer = {
      actorUserId: actor,
      isOwner: membership.role === CommonV1.MembershipRole.MEMBERSHIP_ROLE_OWNER,
      tripArchived: ctx.trip_state === CommonV1.TripState.TRIP_STATE_ARCHIVED,
      closureLocked: response.finance_closure_locked === true,
      ...(owner && active?.includes(owner) && active.includes(actor)
        ? { roster: { ownerUserId: owner, activeMemberUserIds: new Set(active) } }
        : {}),
    };
    return { role: membership.role, viewer };
  }

  async listFundTransactions(
    input: FinanceV1.ListFundTransactionsRequest,
    correlation: string,
    deadline: number,
  ): Promise<FinanceV1.ListFundTransactionsResponse> {
    const id = readUuid(input.fund_id),
      actor = readUuid(input.actor_user_id);
    const fund = await this.funds.findScopeById(id);
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    await this.access(fund.tripId, actor, correlation, deadline);
    try {
      const page = await this.ledger.listByFundId(id, { limit: input.limit, cursor: input.cursor });
      return {
        items: page.items.map((row) => ledgerResponse(row, id)),
        next_cursor: page.nextCursor ?? undefined,
      };
    } catch (error) {
      if (error instanceof LedgerCursorInputError || error instanceof LedgerLimitInputError)
        throw new FinanceReadError('VALIDATION_FAILED');
      throw error;
    }
  }
  async getFund(
    input: { trip_id?: unknown; actor_user_id?: unknown },
    correlation: string,
    deadline: number,
  ): Promise<FinanceV1.GetFundResponse> {
    const trip = readUuid(input.trip_id),
      actor = readUuid(input.actor_user_id);
    await this.access(trip, actor, correlation, deadline);
    const fund = await this.funds.findSummaryByTripId(trip);
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return { fund: fundResponse(fund) };
  }

  /** Public GetFund: the summary plus this viewer's own totals, role and next setup step. */
  async getFundView(
    input: { trip_id?: unknown; actor_user_id?: unknown },
    correlation: string,
    deadline: number,
  ): Promise<FinanceV1.GetFundResponse> {
    const trip = readUuid(input.trip_id),
      actor = readUuid(input.actor_user_id);
    const { viewer } = await this.context(trip, actor, correlation, deadline);
    const fund = await this.funds.findSummaryByTripId(trip);
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return { fund: await this.states.fund(fundResponse(fund), viewer) };
  }

  async authorizeFundViewer(fundId: string, actor: string, correlation: string, deadline: number) {
    const fund = await this.funds.findScopeById(readUuid(fundId));
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return (await this.context(fund.tripId, readUuid(actor), correlation, deadline)).viewer;
  }

  /** Outgoing checkout belongs to the current Holder of an open, active Trip fund. */
  async authorizeQrSandbox(tripId: string, actor: string, correlation: string, deadline: number) {
    const trip = readUuid(tripId),
      user = readUuid(actor);
    await this.access(trip, user, correlation, deadline, true, true);
    const fund = await this.funds.findSummaryByTripId(trip);
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    if (fund.holderUserId !== user) throw new FinanceReadError('PERMISSION_DENIED');
    if (fund.status !== 'OPEN') throw new FinanceReadError('STATE_CONFLICT');
  }

  async authorizeFundRead(fundId: string, actor: string, correlation: string, deadline: number) {
    const fund = await this.funds.findScopeById(readUuid(fundId));
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return this.access(fund.tripId, readUuid(actor), correlation, deadline);
  }

  /** Active member of an ACTIVE (not archived) Trip; role checks stay with the caller. */
  async authorizeActiveFundWrite(
    fundId: string,
    actor: string,
    correlation: string,
    deadline: number,
  ) {
    const fund = await this.funds.findScopeById(readUuid(fundId));
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    return this.access(fund.tripId, readUuid(actor), correlation, deadline, true);
  }

  async authorizePaymentInstruction(
    fundId: string,
    actor: string,
    correlation: string,
    deadline: number,
  ) {
    const fund = await this.funds.findScopeById(readUuid(fundId));
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    await this.access(fund.tripId, readUuid(actor), correlation, deadline, true, true);
  }

  async authorizeReceiptUpload(
    fundId: string,
    actor: string,
    correlation: string,
    deadline: number,
  ) {
    const fund = await this.funds.findScopeById(readUuid(fundId));
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    await this.access(fund.tripId, readUuid(actor), correlation, deadline, true);
  }

  async listPaymentDestinations(
    input: { fund_id?: unknown; actor_user_id?: unknown },
    correlation: string,
    deadline: number,
  ): Promise<FinanceV1.ListPaymentDestinationsResponse> {
    const id = readUuid(input.fund_id),
      actor = readUuid(input.actor_user_id);
    const fund = await this.funds.findScopeById(id);
    if (!fund) throw new FinanceReadError('RESOURCE_NOT_FOUND');
    const role = await this.access(fund.tripId, actor, correlation, deadline);
    const privateAccess =
      role === CommonV1.MembershipRole.MEMBERSHIP_ROLE_OWNER || fund.holderUserId === actor;
    const rows = await this.destinations.listByFund(id, privateAccess);
    return {
      destinations: rows.map((row) => {
        if (row.fund_id !== id) throw new Error('Destination scope mismatch');
        return destinationResponse(row, privateAccess);
      }),
    };
  }
}
