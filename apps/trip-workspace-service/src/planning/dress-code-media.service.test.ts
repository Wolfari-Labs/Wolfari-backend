import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseProvider } from '@wolfari/database';
import pg, { type PoolClient } from 'pg';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { DressCodeImageService } from './dress-code-image.service';

type Harness = (run: (database: { connectionString: string }) => Promise<void>) => Promise<void>;
type Stored = { name: string; lastModified: Date; bytes: Buffer };
const bucket = 'wolfari-trip-dress-images';
const jpeg = Buffer.from([255, 216, 255, 217]);

async function isolated(run: (pool: pg.Pool) => Promise<void>) {
  const helper = pathToFileURL(resolve('scripts/dresscode-v11-test-database.mjs')).href;
  const harness = (await import(/* @vite-ignore */ helper)).withIsolatedTripDatabase as Harness;
  await harness(async ({ connectionString }) => {
    const pool = new pg.Pool({ connectionString });
    try {
      await run(pool);
    } finally {
      await pool.end();
    }
  });
}
async function workspace(pool: pg.Pool) {
  const trip = randomUUID(),
    owner = randomUUID(),
    member = randomUUID();
  await pool.query(
    `INSERT INTO trips(id,name,start_at,end_at,timezone,created_by_user_id)
     VALUES($1,'Private media fixture',clock_timestamp(),clock_timestamp()+interval '2 days','Asia/Ho_Chi_Minh',$2)`,
    [trip, owner],
  );
  await pool.query(
    `INSERT INTO trip_members(trip_id,user_id,role,joined_at)
     VALUES($1,$2,'OWNER',clock_timestamp()),($1,$3,'MEMBER',clock_timestamp())`,
    [trip, owner, member],
  );
  return { trip, owner, member };
}
function setup(pool: pg.Pool) {
  const objects = new Map<string, Stored>();
  const storage = {
    bucketExists: vi.fn().mockResolvedValue(true),
    putObject: vi.fn(async (_bucket: string, key: string, bytes: Buffer) => {
      objects.set(key, { name: key, bytes: Buffer.from(bytes), lastModified: new Date() });
    }),
    getObject: vi.fn(async (_bucket: string, key: string) => {
      const object = objects.get(key);
      if (!object) throw new Error('Missing test object');
      return Readable.from([object.bytes]);
    }),
    removeObject: vi.fn(async (_bucket: string, key: string) => {
      objects.delete(key);
    }),
    listObjectsV2: vi.fn(async function* () {
      for (const object of [...objects.values()]) yield object;
    }),
  };
  const database = {
    query: (text: string, values?: unknown[]) => pool.query(text, values),
    withTransaction: async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
  const service = new DressCodeImageService(
    {} as ConfigService,
    database as unknown as DatabaseProvider,
  );
  Object.assign(service, { client: storage });
  return { service, objects, storage };
}
async function option(pool: pg.Pool, trip: string, owner: string, images: string[]) {
  const proposal = (
    await pool.query(
      `INSERT INTO dresscode_v11_proposals(trip_id,scope_type,scope_key,title,required_attributes,created_by)
     VALUES($1,'TRIP','TRIP','Image proposal',ARRAY['GARMENT'],$2) RETURNING id`,
      [trip, owner],
    )
  ).rows[0].id as string;
  return (
    await pool.query(
      `INSERT INTO dresscode_v11_options(trip_id,proposal_id,attribute,label,value,position,media_ids,created_by)
     VALUES($1,$2,'GARMENT','Áo dài','{"mode":"REQUIRED","name":"Áo dài","accepted_variants":["Truyền thống"]}',0,$3,$4)
     RETURNING id`,
      [trip, proposal, images, owner],
    )
  ).rows[0].id as string;
}

it('typed member uploads stay private until attached and recheck membership and hidden status after storage I/O', async () => {
  await isolated(async (pool) => {
    const { trip, owner, member } = await workspace(pool);
    const { service, storage } = setup(pool);
    try {
      const png = await sharp({
        create: { width: 40, height: 30, channels: 3, background: '#8844aa' },
      })
        .png()
        .toBuffer();
      await expect(service.upload(trip, member, png, 'image/png')).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      });
      const uploaded = await service.uploadMedia(trip, member, png, 'image/png');
      expect(JSON.stringify(uploaded)).not.toContain('trips/');
      expect(
        (
          await pool.query(
            'SELECT status,uploader_id FROM dresscode_v11_media_assets WHERE id=$1',
            [uploaded.image_id],
          )
        ).rows[0],
      ).toEqual({ status: 'STAGED', uploader_id: member });
      expect(await service.downloadMedia(trip, member, uploaded.image_id)).toMatchObject({
        mime_type: 'image/jpeg',
      });
      await expect(service.downloadMedia(trip, owner, uploaded.image_id)).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      await pool.query("UPDATE dresscode_v11_media_assets SET status='AVAILABLE' WHERE id=$1", [
        uploaded.image_id,
      ]);
      await expect(service.downloadMedia(trip, owner, uploaded.image_id)).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      await option(pool, trip, owner, [uploaded.image_id]);
      expect(await service.downloadMedia(trip, owner, uploaded.image_id)).toMatchObject({
        size_bytes: uploaded.size_bytes,
      });
      const another = await workspace(pool);
      await expect(
        service.downloadMedia(another.trip, another.owner, uploaded.image_id),
      ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      storage.getObject.mockImplementationOnce(async (_bucket: string, key: string) => {
        await pool.query(
          "UPDATE dresscode_v11_media_assets SET status='HIDDEN',hidden_at=clock_timestamp(),hidden_by=$2 WHERE id=$1",
          [uploaded.image_id, owner],
        );
        return Readable.from([Buffer.from(key)]);
      });
      await expect(service.downloadMedia(trip, owner, uploaded.image_id)).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      const staged = await service.uploadMedia(trip, member, png, 'image/png');
      await pool.query(
        "UPDATE dresscode_v11_media_assets SET created_at=clock_timestamp()-interval '25 hours' WHERE id=$1",
        [staged.image_id],
      );
      await expect(service.downloadMedia(trip, member, staged.image_id)).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      storage.putObject.mockImplementationOnce(async () => {
        await pool.query(
          'UPDATE trip_members SET left_at=clock_timestamp() WHERE trip_id=$1 AND user_id=$2',
          [trip, member],
        );
      });
      const before = (
        await pool.query(
          'SELECT count(*)::int n FROM dresscode_v11_media_assets WHERE trip_id=$1',
          [trip],
        )
      ).rows[0].n;
      await expect(service.uploadMedia(trip, member, png, 'image/png')).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      expect(
        (
          await pool.query(
            'SELECT count(*)::int n FROM dresscode_v11_media_assets WHERE trip_id=$1',
            [trip],
          )
        ).rows[0].n,
      ).toBe(before);
      await pool.query('UPDATE trips SET archived_at=clock_timestamp() WHERE id=$1', [trip]);
      await expect(service.uploadMedia(trip, owner, png, 'image/png')).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
    } finally {
      service.onApplicationShutdown();
    }
  });
}, 60_000);

it('cleanup discards expired unlinked staging and orphan blobs while retaining linked, hidden and legacy image history', async () => {
  await isolated(async (pool) => {
    const { trip, owner } = await workspace(pool);
    const { service, objects, storage } = setup(pool);
    try {
      const old = new Date(Date.now() - 49 * 3600_000);
      const assets = [];
      for (let position = 0; position < 4; position++) {
        const id = randomUUID(),
          key = service.key(trip, owner, id);
        objects.set(key, { name: key, bytes: jpeg, lastModified: old });
        await pool.query(
          `INSERT INTO dresscode_v11_media_assets(id,trip_id,uploader_id,storage_key,size_bytes,created_at)
           VALUES($1,$2,$3,$4,4,clock_timestamp()-($5::int * interval '1 hour'))`,
          [id, trip, owner, key, position === 3 ? 1 : 49],
        );
        assets.push({ id, key });
      }
      await option(pool, trip, owner, [assets[1]!.id, assets[2]!.id]);
      await pool.query(
        "UPDATE dresscode_v11_media_assets SET status='HIDDEN',hidden_at=clock_timestamp(),hidden_by=$2 WHERE id=$1",
        [assets[2]!.id, owner],
      );
      const orphanKey = service.key(trip, owner, randomUUID());
      objects.set(orphanKey, { name: orphanKey, bytes: jpeg, lastModified: old });
      const legacyKey = service.key(trip, owner, randomUUID());
      objects.set(legacyKey, { name: legacyKey, bytes: jpeg, lastModified: old });
      await pool.query(
        `INSERT INTO dress_codes(trip_id,scope_type,label,source,created_by_user_id,reference_image_key)
         VALUES($1,'TRIP','Legacy image','MANUAL',$2,$3)`,
        [trip, owner, legacyKey],
      );
      await service.cleanup();
      expect(storage.removeObject.mock.calls.map((call) => call[1]).sort()).toEqual(
        [assets[0]!.key, orphanKey].sort(),
      );
      expect(
        (
          await pool.query(
            'SELECT id FROM dresscode_v11_media_assets WHERE trip_id=$1 ORDER BY id',
            [trip],
          )
        ).rows
          .map((row) => row.id)
          .sort(),
      ).toEqual(
        assets
          .slice(1)
          .map((asset) => asset.id)
          .sort(),
      );
      expect(objects.has(legacyKey)).toBe(true);
      expect(storage.removeObject).toHaveBeenCalledWith(bucket, assets[0]!.key);
    } finally {
      service.onApplicationShutdown();
    }
  });
}, 60_000);
