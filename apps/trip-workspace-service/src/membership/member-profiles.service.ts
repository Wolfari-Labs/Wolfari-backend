import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { internalNetworkModeFor, isInternalGrpcTarget } from '@wolfari/common';
import { DatabaseProvider } from '@wolfari/database';
import { IdentityClient } from '@wolfari/contracts/identity-client';
import { CommonV1, type TripV1 } from '@wolfari/contracts/grpc';
import { LifecycleService } from '../operations/lifecycle.service';
import { fail, uuid } from '../trip-common';

@Injectable()
export class MemberProfilesService implements OnApplicationShutdown {
  private readonly identity: IdentityClient;
  private readonly logger = new Logger('MemberProfiles');
  constructor(
    private readonly lifecycle: LifecycleService,
    private readonly database: DatabaseProvider,
    config: ConfigService,
  ) {
    const target = config.getOrThrow<string>('IDENTITY_GRPC_TARGET');
    const secret = config.getOrThrow<string>('TRIP_IDENTITY_SECRET');
    if (!isInternalGrpcTarget(target, internalNetworkModeFor(config)) || secret.length < 32)
      throw new Error('Invalid Trip Identity configuration');
    this.identity = new IdentityClient(target, 'Trip', secret);
  }

  async activeOwnerCandidate(userId: string, correlation: string) {
    const account = await this.identity.getInvitationIdentity(
      { user_id: uuid(userId) },
      correlation,
      Date.now() + 1000,
    );
    return (
      account.found === true &&
      account.user_id === userId &&
      account.status === CommonV1.AccountStatus.ACCOUNT_STATUS_ACTIVE
    );
  }

  async list(
    input: TripV1.ListMembersRequest,
    correlation: string,
    deadline: number,
  ): Promise<TripV1.ListMembersResponse> {
    // Authorization and pagination finish their SQL transaction before any RPC.
    const page = await this.lifecycle.list(input);
    const items = page.items ?? [];
    const ids = [...new Set(items.map((member) => uuid(member.user_id)))];
    const names = new Map<string, string>();
    const avatars = new Map<string, number>();
    if (ids.length) {
      try {
        const result = await this.identity.getProfiles(
          { user_ids: ids },
          correlation,
          Math.min(deadline, Date.now() + 800),
        );
        for (const profile of result.profiles ?? []) {
          if (
            typeof profile.id === 'string' &&
            ids.includes(profile.id) &&
            typeof profile.display_name === 'string' &&
            profile.display_name.trim()
          ) {
            names.set(profile.id, profile.display_name);
            if (profile.avatar_version) avatars.set(profile.id, profile.avatar_version);
          }
        }
      } catch {
        this.logger.warn({
          message: 'MEMBER_PROFILE_ENRICHMENT_UNAVAILABLE',
          correlation_id: correlation,
        });
      }
    }
    // Recheck after the external lookup: revocation must not expose enriched names.
    const access = await this.database.query(
      `SELECT 1 FROM trips t JOIN trip_members m ON m.trip_id=t.id
       WHERE t.id=$1 AND t.deleted_at IS NULL AND m.user_id=$2 AND m.left_at IS NULL`,
      [input.trip_id, input.actor_user_id],
    );
    if (!access.rowCount) return fail('RESOURCE_NOT_FOUND', 404);
    return {
      ...page,
      items: items.map((member) => ({
        ...member,
        display_name: names.get(uuid(member.user_id)),
        avatar_version: member.left_at ? undefined : avatars.get(uuid(member.user_id)),
      })),
    };
  }

  async avatar(input: TripV1.GetMemberAvatarRequest, correlation: string, deadline: number) {
    const ids = [uuid(input.trip_id), uuid(input.actor_user_id), uuid(input.member_id)];
    const activeTarget = async () => {
      const { rows } = await this.database.query<{ user_id: string }>(
        `SELECT target.user_id FROM trips t
         JOIN trip_members viewer ON viewer.trip_id=t.id AND viewer.user_id=$2 AND viewer.left_at IS NULL
         JOIN trip_members target ON target.trip_id=t.id AND target.id=$3 AND target.left_at IS NULL
         WHERE t.id=$1 AND t.deleted_at IS NULL`,
        ids,
      );
      return rows[0]?.user_id;
    };
    const userId = await activeTarget();
    if (!userId) return fail('RESOURCE_NOT_FOUND', 404);
    const { content } = await this.identity.getAvatarThumbnail({ user_id: userId }, correlation, deadline);
    // Membership can be revoked while Identity reads and resizes the private object.
    if (!content?.length || (await activeTarget()) !== userId) return fail('RESOURCE_NOT_FOUND', 404);
    return { content };
  }

  onApplicationShutdown() {
    this.identity.close();
  }
}
