import { promises as dnsPromises } from 'node:dns';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Client, credentials } from '@grpc/grpc-js';
import { loadSync, type MethodDefinition, type ServiceDefinition } from '@grpc/proto-loader';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GRPC_CLIENT_OPTIONS,
  GRPC_LOADER_OPTIONS,
  GRPC_PACKAGES,
  PROTO_PATHS,
  RPC_CATALOG,
} from './grpc';

function methods(path: string, packageName: string, serviceName: string): ServiceDefinition {
  const definition = loadSync(path, GRPC_LOADER_OPTIONS);
  return definition[`${packageName}.${serviceName}`] as ServiceDefinition;
}

describe('gRPC contracts', () => {
  it('retains time filters, unavailable travel legs, zero gaps and incomplete checks on the wire', () => {
    const trip = methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService');
    const list = trip.ListTrips as MethodDefinition<object, object>;
    const window = {
      actor_user_id: 'actor',
      overlaps_from: { seconds: '0', nanos: 0 },
      overlaps_to: { seconds: '12', nanos: 1 },
    };
    expect(list.requestDeserialize(list.requestSerialize(window))).toMatchObject(window);
    const conflicts = trip.GetPlanConflicts as MethodDefinition<object, object>;
    const response = {
      plan_version: 2,
      travel_checked: false,
      items: [
        {
          kind: 'TIGHT_TRANSFER',
          plan_date: '2032-05-01',
          activity_ids: ['a', 'b'],
          gap_seconds: 0,
          travel_seconds: 60,
        },
      ],
    };
    expect(conflicts.responseDeserialize(conflicts.responseSerialize(response))).toMatchObject(
      response,
    );
    const travel = methods(PROTO_PATHS.travel, GRPC_PACKAGES.travel, 'TravelService');
    const transfer = travel.GetTransferDurations as MethodDefinition<object, object>;
    const request = {
      legs: [
        { from: { latitude: 16.01, longitude: 108 }, to: { latitude: 16, longitude: 108.01 } },
      ],
    };
    expect(transfer.requestDeserialize(transfer.requestSerialize(request))).toMatchObject(request);
    const durations = { durations: [{ duration_seconds: 0 }, {}, { duration_seconds: 60 }] };
    expect(transfer.responseDeserialize(transfer.responseSerialize(durations))).toMatchObject(
      durations,
    );
    const walking = { ...request, mode: 2 };
    expect(transfer.requestDeserialize(transfer.requestSerialize(walking))).toMatchObject(walking);
  });
  it('limits notification eligibility to minimal ID/boolean responses and preserves explicit false', () => {
    const identity = methods(PROTO_PATHS.identity, GRPC_PACKAGES.identity, 'IdentityService');
    const method = identity.GetNotificationEligibility as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const userIds = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ];
    expect(method.requestDeserialize(method.requestSerialize({ user_ids: userIds }))).toEqual({
      user_ids: userIds,
    });
    expect(
      method.responseDeserialize(
        method.responseSerialize({
          recipients: userIds.map((user_id, index) => ({
            user_id,
            eligible: index === 0,
            email: 'private@example.test',
            status: 'LOCKED',
            display_name: 'private-name',
            reason: 'private-reason',
          })),
          private_details: 'private',
        }),
      ),
    ).toEqual({
      recipients: [
        { user_id: userIds[0], eligible: true },
        { user_id: userIds[1], eligible: false },
      ],
    });
  });
  it('grants only Automation the new eligibility read without widening existing Identity callers', () => {
    const entry = (method: string) =>
      RPC_CATALOG.find(
        (value) => value.package === GRPC_PACKAGES.identity && value.method === method,
      );
    expect(entry('GetNotificationEligibility')).toMatchObject({
      service: 'IdentityService',
      callers: ['Automation'],
      deadline_ms: 2000,
    });
    expect(entry('GetInvitationIdentity')?.callers).toEqual(['Trip']);
    expect(entry('GetAvatarThumbnail')?.callers).toEqual(['Trip']);
    expect(RPC_CATALOG.find((item) => item.method === 'GetInvitationTicket')?.callers).toEqual([
      'ApiGateway',
    ]);
    expect(RPC_CATALOG.find((item) => item.method === 'GetMemberAvatar')?.callers).toEqual([
      'ApiGateway',
    ]);
    expect(entry('GetProfiles')?.callers).toEqual(['Trip', 'Finance']);
    expect(entry('GetAccountEmailDelivery')?.callers).toEqual(['Automation']);
  });

  it('preserves Finance read presence, exact money and false flags on the wire', () => {
    const finance = methods(PROTO_PATHS.finance, GRPC_PACKAGES.finance, 'FinanceService');
    const get = finance.GetFund as MethodDefinition<object, { fund: Record<string, unknown> }>;
    const absent = get.responseDeserialize(
      get.responseSerialize({ fund: { current_balance: '9007199254740993' } }),
    );
    expect(absent.fund.current_balance).toBe('9007199254740993');
    expect(absent.fund).not.toHaveProperty('budget_amount');
    expect(
      get.responseDeserialize(get.responseSerialize({ fund: { budget_amount: '0' } })).fund
        .budget_amount,
    ).toBe('0');
    const list = finance.ListPaymentDestinations as MethodDefinition<
      object,
      { destinations: Record<string, unknown>[] }
    >;
    const result = list.responseDeserialize(
      list.responseSerialize({ destinations: [{ active: false, is_default: false, version: 1 }] }),
    );
    expect(result.destinations[0]).toEqual({ active: false, is_default: false, version: 1 });
    expect(result.destinations[0]).not.toHaveProperty('account_number');
    for (const method of ['GetFund', 'ListPaymentDestinations']) {
      expect(
        RPC_CATALOG.find(
          (entry) => entry.package === GRPC_PACKAGES.finance && entry.method === method,
        )?.callers,
      ).toEqual(['ApiGateway']);
    }
  });
  it('round-trips additive lifecycle targets and initiator without altering legacy request fields', () => {
    const finance = methods(PROTO_PATHS.finance, GRPC_PACKAGES.finance, 'FinanceService');
    for (const name of ['ExecuteTripOperation', 'CancelOperationIfNotCommitted']) {
      const rpc = finance[name] as MethodDefinition<Record<string, unknown>, object>;
      const legacy = {
        operation_id: 'op',
        request_hash: 'hash',
        authorization_context: { trip_id: 'trip', context_revision: 4 },
      };
      expect(rpc.requestDeserialize(rpc.requestSerialize(legacy))).toEqual(legacy);
      const target = { membership_id: 'membership', user_id: 'target-user', reason: 'Reason' };
      expect(
        rpc.requestDeserialize(rpc.requestSerialize({ ...legacy, membership_target: target })),
      ).toEqual({ ...legacy, membership_target: target });
    }
    const poll = methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService')
      .GetOperationResult as MethodDefinition<object, object>;
    expect(
      poll.requestDeserialize(
        poll.requestSerialize({ operation_id: 'op', actor_user_id: 'initiator' }),
      ),
    ).toEqual({ operation_id: 'op', actor_user_id: 'initiator', _actor_user_id: 'actor_user_id' });
  });
  it('excludes cipher/hash from invitation responses and one-time link from resend', () => {
    const service = methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService');
    const resend = service.ResendInvitation as MethodDefinition<object, object>;
    const value = resend.responseDeserialize(
      resend.responseSerialize({
        invitation: {
          id: 'id',
          version: 2,
          token_hash: 'hidden',
          delivery_token_ciphertext: 'hidden',
        },
        one_time_link: 'hidden',
      }),
    );
    expect(JSON.stringify(value)).not.toContain('hidden');
    const delivery = service.GetInvitationDelivery as MethodDefinition<object, object>;
    expect(
      delivery.requestDeserialize(
        delivery.requestSerialize({ invitation_id: 'id', expected_invitation_version: 4 }),
      ),
    ).toMatchObject({ expected_invitation_version: 4 });
  });
  it('round-trips activity PATCH presence, clears, timestamps and zero position', () => {
    const method = methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService')
      .UpdateActivity as MethodDefinition<Record<string, unknown>, Record<string, unknown>>;
    const roundTrip = (input: Record<string, unknown>) =>
      method.requestDeserialize(method.requestSerialize(input));
    const absent = roundTrip({});
    for (const key of ['description', 'starts_at', 'ends_at', 'position']) {
      expect(Object.hasOwn(absent, key)).toBe(false);
    }
    const value = roundTrip({
      description: { value: '' },
      starts_at: { value: { seconds: '1800000000', nanos: 123000000 } },
      position: 0,
    });
    expect(value.description).toEqual({ value: '', change: 'value' });
    expect(value.starts_at).toEqual({
      value: { seconds: '1800000000', nanos: 123000000 },
      change: 'value',
    });
    expect(value.position).toBe(0);
    const clear = roundTrip({ description: { clear: true }, ends_at: { clear: true } });
    expect(clear.description).toEqual({ clear: true, change: 'clear' });
    expect(clear.ends_at).toEqual({ clear: true, change: 'clear' });
  });

  it('round-trips clothing notices without widening the Trip-only caller contract', () => {
    const travel = methods(PROTO_PATHS.travel, GRPC_PACKAGES.travel, 'TravelService');
    const rpc = travel.EvaluateClothingNotices as MethodDefinition<
      { context_json: string },
      { result_json: string }
    >;
    const context = { timezone: 'Asia/Ho_Chi_Minh', activities: [] };
    expect(
      rpc.requestDeserialize(rpc.requestSerialize({ context_json: JSON.stringify(context) })),
    ).toEqual({ context_json: JSON.stringify(context) });
    expect(
      rpc.responseDeserialize(rpc.responseSerialize({ result_json: '{"rule_version":"2.1"}' })),
    ).toEqual({ result_json: '{"rule_version":"2.1"}' });
    expect(RPC_CATALOG.find((entry) => entry.method === 'EvaluateClothingNotices')).toMatchObject({
      package: GRPC_PACKAGES.travel,
      service: 'TravelService',
      callers: ['Trip'],
      deadline_ms: 20000,
    });
  });

  it('loads exactly the 182 RPCs declared by the catalog', () => {
    const loaded = [
      [
        GRPC_PACKAGES.identity,
        'IdentityService',
        methods(PROTO_PATHS.identity, GRPC_PACKAGES.identity, 'IdentityService'),
      ],
      [
        GRPC_PACKAGES.trip,
        'TripService',
        methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService'),
      ],
      [
        GRPC_PACKAGES.finance,
        'FinanceService',
        methods(PROTO_PATHS.finance, GRPC_PACKAGES.finance, 'FinanceService'),
      ],
      [
        GRPC_PACKAGES.travel,
        'TravelService',
        methods(PROTO_PATHS.travel, GRPC_PACKAGES.travel, 'TravelService'),
      ],
      [
        GRPC_PACKAGES.automation,
        'AutomationService',
        methods(PROTO_PATHS.automation, GRPC_PACKAGES.automation, 'AutomationService'),
      ],
    ];
    const loadedMethods = loaded
      .flatMap(([packageName, serviceName, service]) =>
        Object.keys(service as ServiceDefinition).map(
          (method) => `${packageName}.${serviceName}/${method}`,
        ),
      )
      .sort();
    const catalogMethods = RPC_CATALOG.map(
      (entry) => `${entry.package}.${entry.service}/${entry.method}`,
    ).sort();
    expect(loadedMethods).toEqual(catalogMethods);
    expect(RPC_CATALOG).toHaveLength(182);
    expect(RPC_CATALOG.find((entry) => entry.method === 'GetPlanConflicts')).toMatchObject({
      callers: ['ApiGateway'],
      deadline_ms: 2000,
    });
    expect(RPC_CATALOG.find((entry) => entry.method === 'GetTransferDurations')).toMatchObject({
      callers: ['Trip'],
      deadline_ms: 1200,
    });
    expect(
      RPC_CATALOG.filter((entry) => entry.deadline_ms === 10_000)
        .map((entry) => entry.method)
        .sort(),
    ).toEqual(['GetRoute', 'GetWeather']);
  });

  it('round-trips Price Watch patch presence, explicit clears and int64 strings', () => {
    const service = methods(PROTO_PATHS.automation, GRPC_PACKAGES.automation, 'AutomationService');
    const update = service.UpdatePriceWatch as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const absent = update.requestDeserialize(
      update.requestSerialize({
        actor_user_id: '00000000-0000-4000-8000-000000000001',
        watch_id: '00000000-0000-4000-8000-000000000002',
        expected_version: 3,
        patch: {},
      }),
    ) as { patch: Record<string, unknown> };
    expect(Object.hasOwn(absent.patch, 'threshold_price')).toBe(false);
    expect(Object.hasOwn(absent.patch, 'return_date')).toBe(false);
    const changed = update.requestDeserialize(
      update.requestSerialize({
        actor_user_id: '00000000-0000-4000-8000-000000000001',
        watch_id: '00000000-0000-4000-8000-000000000002',
        expected_version: 3,
        patch: {
          threshold_price: '9223372036854775807',
          return_date: { clear: true },
          cabin_class: { value: '' },
        },
      }),
    ) as { patch: Record<string, unknown> };
    expect(changed.patch.threshold_price).toBe('9223372036854775807');
    expect(changed.patch.return_date).toEqual({ clear: true, change: 'clear' });
    expect(changed.patch.cabin_class).toEqual({ value: '', change: 'value' });
  });

  it('round-trips notification preference presence and excludes device tokens from responses', () => {
    const service = methods(PROTO_PATHS.automation, GRPC_PACKAGES.automation, 'AutomationService');
    const update = service.UpdateNotificationPreferences as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const request = update.requestDeserialize(
      update.requestSerialize({
        actor_user_id: '00000000-0000-4000-8000-000000000001',
        push_enabled: false,
        email_enabled: true,
        group_overrides: [{ group: 6, push: false }],
        expected_version: 1,
      }),
    ) as Record<string, unknown>;
    expect(request).toMatchObject({ push_enabled: false, email_enabled: true });
    expect(Object.hasOwn(request, 'push_enabled')).toBe(true);
    const list = service.ListNotifications as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const filtered = list.requestDeserialize(
      list.requestSerialize({ actor_user_id: 'user', unread: false }),
    );
    expect(Object.hasOwn(filtered, 'unread')).toBe(true);
    const register = service.RegisterDevice as MethodDefinition<object, object>;
    const response = register.responseDeserialize(
      register.responseSerialize({
        device: { id: 'device', platform: 3, active: true, token: 'must-not-leak' },
      }),
    );
    expect(JSON.stringify(response)).not.toContain('must-not-leak');
  });

  it('round-trips Trip PATCH absent, empty-string and clear states', () => {
    const service = methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService');
    const method = service.UpdateTrip as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const base = {
      operation_id: '00000000-0000-4000-8000-000000000011',
      actor_user_id: '00000000-0000-4000-8000-000000000002',
      trip_id: '00000000-0000-4000-8000-000000000003',
      expected_export_revision: 4,
      expected_plan_version: 7,
    };
    const absent = method.requestDeserialize(method.requestSerialize(base));
    expect('name' in absent).toBe(false);
    expect('description' in absent).toBe(false);
    expect('public_description' in absent).toBe(false);

    const changes = method.requestDeserialize(
      method.requestSerialize({
        ...base,
        name: '',
        description: { value: '' },
        public_description: { clear: true },
      }),
    ) as Record<string, unknown>;
    expect(changes.name).toBe('');
    expect(changes.description).toEqual({ value: '', change: 'value' });
    expect(changes.public_description).toEqual({ clear: true, change: 'clear' });
  });

  it('round-trips Trip access flags and Plan policy mutation without changing existing fields', () => {
    const service = methods(PROTO_PATHS.trip, GRPC_PACKAGES.trip, 'TripService');
    const access = service.GetAccessContext as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const context = access.responseDeserialize(
      access.responseSerialize({
        context: {
          trip_id: '00000000-0000-4000-8000-000000000003',
          allowed: false,
          permissions: ['TRIP_VIEW'],
          can_read_trip: true,
          can_update_trip_metadata: false,
          can_edit_plan: false,
        },
      }),
    ) as { context: Record<string, unknown> };
    expect(context.context).toMatchObject({
      allowed: false,
      permissions: ['TRIP_VIEW'],
      can_read_trip: true,
      can_update_trip_metadata: false,
      can_edit_plan: false,
    });

    const update = service.UpdatePlanPolicy as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const request = update.requestDeserialize(
      update.requestSerialize({
        operation_id: '00000000-0000-4000-8000-000000000011',
        actor_user_id: '00000000-0000-4000-8000-000000000002',
        trip_id: '00000000-0000-4000-8000-000000000003',
        policy: 2,
        editor_member_ids: ['00000000-0000-4000-8000-000000000004'],
        expected_membership_revision: 7,
      }),
    );
    expect(request).toMatchObject({
      policy: 2,
      editor_member_ids: ['00000000-0000-4000-8000-000000000004'],
      expected_membership_revision: 7,
    });
  });

  it('round-trips snake_case, optional presence, Timestamp, enums and large integer strings', () => {
    const service = methods(PROTO_PATHS.finance, GRPC_PACKAGES.finance, 'FinanceService');
    const method = service.GetExportSnapshot as MethodDefinition<
      Record<string, unknown>,
      Record<string, unknown>
    >;
    const response = {
      snapshot: {
        fund: {
          id: '00000000-0000-4000-8000-000000000006',
          trip_id: '00000000-0000-4000-8000-000000000003',
          holder_user_id: '00000000-0000-4000-8000-000000000002',
          currency: 'VND',
          budget_amount: '9223372036854775807',
          current_balance: '9007199254740993',
          reserved_refund: '0',
          available_balance: '9007199254740993',
          status: 1,
          finance_version: 7,
        },
        contributions: [],
        expenses: [
          {
            id: 'expense',
            title: 'Taxi',
            amount: '9007199254740993',
            status: 'PAID',
            paid_at: { seconds: '9007199254740993', nanos: 123 },
            version: 1,
          },
        ],
        notes: [],
        refunds: [],
        ledger: [
          {
            id: 'ledger',
            sequence: '9007199254740993',
            direction: 2,
            transaction_type: 'EXPENSE',
            amount: '9007199254740993',
            balance_after: '0',
            created_at: { seconds: '9007199254740993', nanos: 0 },
          },
        ],
        environment: 'TEST',
      },
      finance_version: 7,
      captured_at: { seconds: '9007199254740993', nanos: 456 },
    };
    const decoded = method.responseDeserialize(
      method.responseSerialize(response),
    ) as typeof response;
    expect(decoded.snapshot.fund.current_balance).toBe('9007199254740993');
    expect(decoded.snapshot.ledger[0]?.sequence).toBe('9007199254740993');
    expect(decoded.captured_at.seconds).toBe('9007199254740993');
    expect(decoded.snapshot.fund.status).toBe(1);
    expect('description' in decoded.snapshot.expenses[0]!).toBe(false);

    response.snapshot.expenses[0]!.description = '';
    const withEmpty = method.responseDeserialize(
      method.responseSerialize(response),
    ) as typeof response;
    expect(withEmpty.snapshot.expenses[0]!.description).toBe('');
  });
});

// The Compose stack names targets by Docker service name, and Docker forwards TXT queries to the
// host's DNS, so internal channels must not ask DNS for a service config.
describe('internal gRPC clients', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['without', 'ask', undefined, 1],
    ['with', 'do not ask', GRPC_CLIENT_OPTIONS, 0],
  ] as const)(
    'built %s GRPC_CLIENT_OPTIONS %s DNS for a TXT service config',
    async (_built, _asks, options, txtQueries) => {
      // Answered in-process: no real DNS query and no address to connect to.
      const lookup = vi.spyOn(dnsPromises, 'lookup').mockResolvedValue([] as never);
      const txt = vi.spyOn(dnsPromises, 'resolveTxt').mockResolvedValue([]);
      // With grpc_proxy, https_proxy or http_proxy set, the channel would look up the proxy instead.
      const client = new Client('finance-service:3204', credentials.createInsecure(), {
        ...options,
        'grpc.enable_http_proxy': 0,
      });
      try {
        client.getChannel().getConnectivityState(true);
        // grpc-js starts the TXT query, if any, in the same step as the address lookup.
        await vi.waitFor(() =>
          expect(lookup).toHaveBeenCalledWith('finance-service', { all: true }),
        );
        expect(txt).toHaveBeenCalledTimes(txtQueries);
      } finally {
        client.close();
      }
    },
  );

  it('are all built with GRPC_CLIENT_OPTIONS', () => {
    // Run from the repository root, like the other tests of this package.
    const root = process.cwd();
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return sources(path);
        return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
      });
    // Each `new Client(...)` or `new grpc.Client(...)` call, its parentheses balanced.
    const calls = (text: string) =>
      [...text.matchAll(/new\s+(?:\w+\.)?Client\s*\(/g)].map(({ 0: start, index = 0 }) => {
        let end = index + start.length - 1;
        for (let depth = 0; end < text.length; end++) {
          if (text[end] === '(') depth++;
          else if (text[end] === ')' && --depth === 0) break;
        }
        return text.slice(index, end + 1);
      });
    const files = ['apps', 'packages']
      .flatMap((group) =>
        readdirSync(join(root, group)).map((name) => join(root, group, name, 'src')),
      )
      .filter((dir) => existsSync(dir))
      .flatMap(sources)
      .map((file) => ({
        file: relative(root, file).replace(/\\/g, '/'),
        text: readFileSync(file, 'utf8'),
      }));
    // MinIO's Client has the same name; a file that builds gRPC clients imports @grpc/grpc-js.
    const clients = files
      .filter(({ text }) => /from ['"]@grpc\/grpc-js['"]/.test(text))
      .flatMap(({ file, text }) => calls(text).map((call) => ({ file, call })));
    expect(clients.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        'apps/api-gateway/src/finance-client.ts',
        'packages/contracts/src/trip-client.ts',
      ]),
    );
    for (const { file, call } of clients) expect(call, file).toContain('GRPC_CLIENT_OPTIONS');
    // Clients built any other way would escape the check above: extend it before using one.
    const otherBuilders =
      /\b(?:make(?:Generic)?ClientConstructor|loadPackageDefinition|ClientsModule|ClientProxyFactory|ClientGrpcProxy)\b|@Client\(/;
    expect(files.filter(({ text }) => otherBuilders.test(text)).map(({ file }) => file)).toEqual(
      [],
    );
  });
});
