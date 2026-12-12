import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseProvider } from '@wolfari/database';
import { Client } from 'minio';
import sharp from 'sharp';
import { Agent } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fail, uuid, type QueryClient } from '../trip-common';
import { ACCESS_SQL, type AccessRow } from './plan.projection';
import { isPlanEditor } from './plan.service';

export const DRESS_IMAGE_LIMIT = 2 * 1024 * 1024;
const BUCKET = 'wolfari-trip-dress-images';
const MIME = 'image/jpeg';
const STAGED_TTL_HOURS = 24;
const ORPHAN_TTL_HOURS = 48;

@Injectable()
export class DressCodeImageService implements OnApplicationShutdown {
  private client?: Client;
  private cleanupTimer?: ReturnType<typeof setInterval>;
  private readonly agent = new Agent({ keepAlive: false, timeout: 5000, maxSockets: 2 });
  constructor(
    private readonly config: ConfigService,
    private readonly db: DatabaseProvider,
  ) {}
  private get storage() {
    if (!this.client) {
      const [host, port] = (this.config.get<string>('MINIO_ENDPOINT') ?? '').split(':');
      if (!host || !/^\d+$/.test(port ?? '')) return fail('SERVICE_UNAVAILABLE', 503);
      this.client = new Client({
        endPoint: host,
        port: Number(port),
        useSSL: false,
        accessKey: this.config.getOrThrow<string>('MINIO_ACCESS_KEY'),
        secretKey: this.config.getOrThrow<string>('MINIO_SECRET_KEY'),
        transportAgent: this.agent,
      });
    }
    return this.client;
  }
  key(tripId: string, actorId: string, imageId: string) {
    return `trips/${uuid(tripId)}/dress-images/${uuid(actorId)}/${uuid(imageId)}.jpg`;
  }
  async authorize(tripId: string, actorId: string, write: boolean, allowArchived = false) {
    const row = (await this.db.query<AccessRow>(ACCESS_SQL, [uuid(tripId), uuid(actorId)])).rows[0];
    if (!row) return fail('RESOURCE_NOT_FOUND', 404);
    if (write && !isPlanEditor(row.role, row.plan_edit_policy, row.selected_editor))
      return fail('PERMISSION_DENIED', 403);
    if (write && !allowArchived && row.archived_at !== null) return fail('STATE_CONFLICT', 409);
  }
  async upload(tripId: string, actorId: string, content: Uint8Array, mime: string) {
    await this.authorize(tripId, actorId, true);
    return this.store(tripId, actorId, content, mime);
  }
  private async store(tripId: string, actorId: string, content: Uint8Array, mime: string) {
    if (!(content instanceof Uint8Array)) return fail('VALIDATION_FAILED', 400);
    const bytes = Buffer.from(content);
    if (
      !bytes.length ||
      bytes.length > DRESS_IMAGE_LIMIT ||
      !['image/jpeg', 'image/png'].includes(mime)
    )
      return fail('VALIDATION_FAILED', 400);
    const jpeg = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if ((mime === 'image/jpeg' && !jpeg) || (mime === 'image/png' && !png))
      return fail('VALIDATION_FAILED', 400);
    let cleaned: Buffer;
    try {
      const image = sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'error' });
      const metadata = await image.metadata();
      if (
        !metadata.width ||
        !metadata.height ||
        metadata.width * metadata.height > 20_000_000 ||
        (metadata.pages ?? 1) !== 1
      )
        throw Error('Invalid image');
      cleaned = await image
        .rotate()
        .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 82 })
        .toBuffer();
      if (!cleaned.length || cleaned.length > DRESS_IMAGE_LIMIT) throw Error('Image limit');
    } catch {
      return fail('VALIDATION_FAILED', 400);
    }
    const imageId = randomUUID(),
      key = this.key(tripId, actorId, imageId);
    try {
      if (!(await this.storage.bucketExists(BUCKET))) {
        try {
          await this.storage.makeBucket(BUCKET);
        } catch (error) {
          if (!(await this.storage.bucketExists(BUCKET))) throw error;
        }
      }
      await this.storage.putObject(BUCKET, key, cleaned, cleaned.length, { 'Content-Type': MIME });
    } catch {
      return fail('SERVICE_UNAVAILABLE', 503);
    }
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(() => {
        void this.cleanup().catch(() => {});
      }, 3600_000);
      this.cleanupTimer.unref();
    }
    return { image_id: imageId, mime_type: MIME, size_bytes: cleaned.length };
  }
  private async memberUploadAccess(tripId: string, actorId: string, client?: QueryClient) {
    const row = client
      ? (await client.query<AccessRow>(ACCESS_SQL, [tripId, actorId])).rows[0]
      : (await this.db.query<AccessRow>(ACCESS_SQL, [tripId, actorId])).rows[0];
    if (!row) return fail('RESOURCE_NOT_FOUND', 404);
    if (row.archived_at !== null) return fail('STATE_CONFLICT', 409);
  }
  /** Typed uploads are member contributions; they do not create or confirm a group rule. */
  async uploadMedia(tripId: string, actorId: string, content: Uint8Array, mime: string) {
    tripId = uuid(tripId);
    actorId = uuid(actorId);
    await this.memberUploadAccess(tripId, actorId);
    const result = await this.store(tripId, actorId, content, mime);
    await this.db.withTransaction(async (client) => {
      await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [tripId]);
      // Membership writers take the same Trip lock. A revoked uploader cannot publish a registry row.
      await this.memberUploadAccess(tripId, actorId, client);
      await client.query(
        `INSERT INTO dresscode_v11_media_assets(id,trip_id,uploader_id,storage_key,mime_type,size_bytes)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          result.image_id,
          tripId,
          actorId,
          this.key(tripId, actorId, result.image_id),
          MIME,
          result.size_bytes,
        ],
      );
    });
    // An uncertain registration outcome must not delete a possibly committed object. Cleanup handles orphans.
    return result;
  }
  private async mediaKey(tripId: string, actorId: string, mediaId: string) {
    await this.authorize(tripId, actorId, false);
    const asset = (
      await this.db.query<{ storage_key: string }>(
        `SELECT a.storage_key FROM dresscode_v11_media_assets a
       WHERE a.id=$1 AND a.trip_id=$2 AND (
         (a.status='STAGED' AND a.uploader_id=$3
           AND a.created_at>clock_timestamp()-($4::int * interval '1 hour'))
         OR (a.status='AVAILABLE' AND EXISTS(
           SELECT 1 FROM dresscode_v11_options o
           WHERE o.trip_id=a.trip_id AND a.id=ANY(o.media_ids)
         ))
       )`,
        [mediaId, tripId, actorId, STAGED_TTL_HOURS],
      )
    ).rows[0];
    if (!asset) return fail('RESOURCE_NOT_FOUND', 404);
    return asset.storage_key;
  }
  async downloadMedia(tripId: string, actorId: string, mediaId: string) {
    tripId = uuid(tripId);
    actorId = uuid(actorId);
    mediaId = uuid(mediaId);
    const key = await this.mediaKey(tripId, actorId, mediaId);
    const result = await this.readImage(tripId, key);
    // Do not deliver bytes if membership was revoked or the image hidden during storage I/O.
    if ((await this.mediaKey(tripId, actorId, mediaId)) !== key)
      return fail('RESOURCE_NOT_FOUND', 404);
    return result;
  }
  async validate(tripId: string, actorId: string, imageId: string) {
    await this.authorize(tripId, actorId, true);
    const key = this.key(tripId, actorId, imageId);
    try {
      const stat = await this.storage.statObject(BUCKET, key);
      if (stat.size < 1 || stat.size > DRESS_IMAGE_LIMIT || stat.metaData['content-type'] !== MIME)
        return fail('VALIDATION_FAILED', 400);
      if (!stat.lastModified || Date.now() - stat.lastModified.getTime() >= 24 * 3600_000)
        return fail('VALIDATION_FAILED', 400);
    } catch (error) {
      if (
        ['NotFound', 'NoSuchKey', 'NoSuchObject'].includes(
          String((error as { code?: string }).code),
        )
      )
        return fail('RESOURCE_NOT_FOUND', 404);
      throw error;
    }
    return key;
  }
  async download(tripId: string, actorId: string, dressCodeId: string, proposalId?: string) {
    await this.authorize(tripId, actorId, false);
    if (proposalId && dressCodeId) return fail('VALIDATION_FAILED', 400);
    const row = (
      await this.db.query<{ reference_image_key: string | null }>(
        proposalId
          ? 'SELECT reference_image_key FROM dresscode_proposals WHERE id=$1 AND trip_id=$2'
          : 'SELECT reference_image_key FROM dress_codes WHERE id=$1 AND trip_id=$2',
        [uuid(proposalId ?? dressCodeId), uuid(tripId)],
      )
    ).rows[0];
    if (!row?.reference_image_key) return fail('RESOURCE_NOT_FOUND', 404);
    return this.readImage(tripId, row.reference_image_key);
  }
  private async readImage(tripId: string, key: string) {
    if (!key.startsWith(`trips/${uuid(tripId)}/dress-images/`))
      return fail('SERVICE_UNAVAILABLE', 503);
    const stream = await this.storage.getObject(BUCKET, key);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const value of stream) {
        const part = Buffer.from(value);
        size += part.length;
        if (size > DRESS_IMAGE_LIMIT) {
          stream.destroy();
          return fail('SERVICE_UNAVAILABLE', 503);
        }
        chunks.push(part);
      }
    } finally {
      stream.destroy();
    }
    if (!size) return fail('RESOURCE_NOT_FOUND', 404);
    return { content: Buffer.concat(chunks), mime_type: MIME, size_bytes: size };
  }
  async cleanup() {
    for await (const object of this.storage.listObjectsV2(BUCKET, 'trips/', true)) {
      if (
        !object.name ||
        !object.lastModified ||
        Date.now() - object.lastModified.getTime() < ORPHAN_TTL_HOURS * 3600_000
      )
        continue;
      const staged = (
        await this.db.query<{ trip_id: string }>(
          `SELECT trip_id FROM dresscode_v11_media_assets
         WHERE storage_key=$1 AND status='STAGED'
           AND created_at<clock_timestamp()-($2::int * interval '1 hour')`,
          [object.name, ORPHAN_TTL_HOURS],
        )
      ).rows[0];
      if (staged) {
        await this.db.withTransaction(async (client) => {
          await client.query('SELECT id FROM trips WHERE id=$1 FOR UPDATE', [staged.trip_id]);
          await client.query(
            `DELETE FROM dresscode_v11_media_assets a
             WHERE a.storage_key=$1 AND a.status='STAGED'
               AND a.created_at<clock_timestamp()-($2::int * interval '1 hour')
               AND NOT EXISTS(SELECT 1 FROM dresscode_v11_options o
                 WHERE o.trip_id=a.trip_id AND a.id=ANY(o.media_ids))`,
            [object.name, ORPHAN_TTL_HOURS],
          );
        });
      }
      const used = await this.db.query(
        `SELECT id FROM dress_codes WHERE reference_image_key=$1
         UNION ALL SELECT id FROM dresscode_proposals WHERE reference_image_key=$1
         UNION ALL SELECT id FROM dresscode_v11_media_assets WHERE storage_key=$1 LIMIT 1`,
        [object.name],
      );
      if (!used.rows.length) await this.storage.removeObject(BUCKET, object.name);
    }
  }
  onApplicationShutdown() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.agent.destroy();
  }
}
