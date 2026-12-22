#!/usr/bin/env node
// End-to-end read of the local photo route, without a user session or any changes to the stack.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { appEnvironment, apps, readEnv, root } from '../../config.mjs';
import { readJson, saveJson, sha } from './discover.mjs';
import { reviewedBatch, variantDigest } from './local-batch.mjs';
import { assertDevelopment, localServices, verifyInput } from './local-scope.mjs';

const base = 'http://127.0.0.1:23300/api/v1/travel/poi-images/';
const missing = '0'.repeat(64);
async function request(file, status) {
  const response = await fetch(base + file, {
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.status !== status)
    throw Error('Unexpected HTTP ' + response.status + ' for ' + file);
  if (
    status === 200 &&
    (response.headers.get('content-type') !== 'image/webp' ||
      !response.headers.get('cache-control')?.includes('immutable') ||
      bytes.subarray(8, 12).toString() !== 'WEBP')
  )
    throw Error('Invalid public WebP response');
  return bytes;
}

export async function smoke(dir, { inactive = false, data } = {}) {
  const { pois } = data ?? (await verifyInput(dir));
  const { db } = await localServices();
  const children = [];
  const start = async (name, changes) => {
    const app = apps.find((a) => a.name === name);
    const values = await readEnv(resolve(root, 'apps', name, '.env'));
    if (values.NODE_ENV !== 'development') throw Error('Development build required');
    if (name === 'travel-intelligence-service') assertDevelopment(values);
    const env = appEnvironment(app, { ...values, ...changes });
    env.WOLFARI_INTERNAL_NETWORK = 'loopback';
    const child = fork(resolve(root, 'apps', name, 'dist/main.js'), [], {
      env,
      cwd: root,
      execArgv: [],
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    children.push(child);
    child.stderr.resume();
    return child;
  };
  try {
    await start('travel-intelligence-service', { TRAVEL_PORT: '23303', TRAVEL_GRPC_PORT: '23323' });
    await start('api-gateway', {
      GATEWAY_PORT: '23300',
      TRAVEL_GRPC_TARGET: '127.0.0.1:23323',
      TRAVEL_HTTP_URL: 'http://127.0.0.1:23303',
    });
    for (let tries = 0; ; tries++) {
      if (children.some((child) => child.exitCode !== null))
        throw Error('Local service exited during startup');
      try {
        await request(missing + '/320.webp', 404);
        break;
      } catch (e) {
        if (tries >= 30) throw e;
        await wait(400);
      }
    }
    const { accepted: rows, fingerprint } = data ?? (await reviewedBatch(dir));
    await request(rows[0].hero.sha256 + '/999.webp', 404);
    const report = {
      at: new Date().toISOString(),
      gateway: base,
      unknown404: true,
      wrongWidth404: true,
      images: 0,
      variants: 0,
      byRegion: {},
    };
    const current = (await db.query('SELECT id FROM poi_media_batches WHERE is_active')).rows[0];
    if (inactive) {
      if (current) throw Error('An active batch already exists');
      await request(rows[0].hero.sha256 + '/640.webp', 404);
      report.inactive404 = true;
    } else {
      const verified = await readJson(dir, 'verified.json');
      if (!current || current.id !== verified.id || fingerprint !== verified.fingerprint)
        throw Error('Not the verified active batch');
      const variants = [];
      const ids = new Map(pois.map((p) => [p.key, p.id]));
      const require = createRequire(import.meta.url);
      const { heroImages } = require(
        resolve(root, 'apps/travel-intelligence-service/dist/poi-media.js'),
      );
      const { publicPlaceImage } = require(
        resolve(root, 'apps/api-gateway/dist/poi-image-http.js'),
      );
      for (let n = 0; n < rows.length; n += 30) {
        const group = rows.slice(n, n + 30);
        const images = await heroImages(
          db,
          group.map((s) => ids.get(s.key)),
        );
        let offset = 0;
        async function checkPlaces() {
          while (offset < group.length) {
            const s = group[offset++];
            const projected = publicPlaceImage(images.get(ids.get(s.key)));
            if (
              !projected ||
              projected.license !== s.hero.license.code ||
              projected.source_url !== s.hero.page ||
              !projected.attribution
            )
              throw Error('Place hero projection mismatch for ' + s.name);
            for (const [field, width] of [
              ['small_url', 320],
              ['thumbnail_url', 640],
              ['url', 1280],
            ]) {
              const path = s.hero.sha256 + '/' + width + '.webp';
              if (projected[field] !== '/api/v1/travel/poi-images/' + path)
                throw Error('Incorrect image URL');
              variants.push([path, sha(await request(path, 200))]);
              report.variants++;
            }
            for (const photo of s.gallery) {
              for (const width of [320, 640, 1280]) {
                const path = photo.sha256 + '/' + width + '.webp';
                variants.push([path, sha(await request(path, 200))]);
                report.variants++;
              }
            }
            report.images++;
            report.byRegion[s.province] = (report.byRegion[s.province] ?? 0) + 1;
          }
        }
        await Promise.all(Array.from({ length: 4 }, checkPlaces));
      }
      if (report.images !== verified.heroes || report.variants !== verified.variants)
        throw Error('Runtime count differs from storage');
      report.variants_sha256 = variantDigest(variants);
      if (report.variants_sha256 !== verified.variants_sha256)
        throw Error('Image bytes differ from storage, repeat verify and smoke');
      report.id = current.id;
    }
    await saveJson(dir, inactive ? 'smoke-inactive.json' : 'smoke-active.json', report);
    console.log(JSON.stringify(report));
  } finally {
    await db.end();
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null) return;
        const closed = once(child, 'exit');
        if (child.connected) child.send('shutdown');
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill();
        }, 5000);
        await closed;
        clearTimeout(timer);
      }),
    );
  }
}
