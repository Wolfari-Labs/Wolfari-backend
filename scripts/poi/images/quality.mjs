import { createRequire } from 'node:module';

// Use the same decoder and size cap as the WebP writer in run.mjs.
const sharp = createRequire(new URL('../../../apps/finance-service/package.json', import.meta.url))(
  'sharp',
);
const RASTER = new Set(['jpeg', 'webp', 'png', 'tiff']);
const clamp = (value) => Math.min(1, Math.max(0, value));
const round = (value) => Math.round(value * 1000) / 1000;

async function differenceHash(data, width, height) {
  const pixels = await sharp(data, { raw: { width, height, channels: 1 } })
    .resize(9, 8, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = y * 9 + x;
      bits = (bits << 1n) | (pixels[i] > pixels[i + 1] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

/** Compare dHashes within a POI only. Never use this as evidence that two POIs match. */
export function nearDuplicate(a, b) {
  const valid = (hash) => typeof hash === 'string' && /^[0-9a-f]{16}$/i.test(hash);
  if (!valid(a) || !valid(b)) return false;
  let diff = BigInt('0x' + a) ^ BigInt('0x' + b);
  for (let n = 0; diff && n < 5; n++) diff &= diff - 1n;
  return diff === 0n;
}

function measure(data, width, height) {
  let sum = 0,
    squares = 0,
    dark = 0,
    bright = 0,
    energy = 0;
  for (const value of data) {
    sum += value;
    squares += value ** 2;
    if (value <= 12) dark++;
    if (value >= 243) bright++;
  }
  // RMS of the 4-neighbour Laplacian. Limit the influence of a few hard edges.
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - width] - data[i + width];
      energy += Math.min(lap * lap, 96 * 96);
    }
  }
  const mean = sum / data.length;
  return {
    mean: round(mean),
    contrast: round(Math.sqrt(Math.max(0, squares / data.length - mean ** 2))),
    shadows: round(dark / data.length),
    highlights: round(bright / data.length),
    sharpness: round(Math.sqrt(energy / ((width - 2) * (height - 2)))),
  };
}

/**
 * Inspect downloaded pixels, independently of the original's metadata and the POI match.
 * A 1280-wide derivative of an eligible 2:1 original can be 640 px tall. Keep the original
 * hero/gallery resolution checks in lib.mjs, and reject tiny or broken downloads here.
 */
export async function inspectImage(buffer) {
  let width = 0,
    height = 0;
  const reject = (reason, metrics) => ({
    ok: false,
    reason,
    width,
    height,
    quality: 0,
    hash: '',
    ...metrics,
  });
  if (!Buffer.isBuffer(buffer) || !buffer.length) return reject('decode');
  let sample;
  try {
    const input = sharp(buffer, { limitInputPixels: 60_000_000, failOn: 'warning' });
    const meta = await input.metadata();
    if (!RASTER.has(meta.format) || (meta.pages ?? 1) > 1) return reject('unsupported');
    ({ width, height } = meta.autoOrient);
    if (Math.min(width, height) < 600) return reject('too_small');
    // Use a fixed working scale to compare sharpness across different source sizes.
    sample = await input
      .rotate()
      .flatten()
      .resize(768, 768, { fit: 'inside', withoutEnlargement: true })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    return reject('decode');
  }
  const { data, info } = sample;
  const stats = measure(data, info.width, info.height);
  // A clear skyline against a dark night sky can still carry plenty of contrast.
  if (stats.mean < 12 || (stats.mean < 20 && stats.contrast < 18) || stats.shadows > 0.8)
    return reject('underexposed', stats);
  if (stats.mean > 235 || stats.highlights > 0.8) return reject('overexposed', stats);
  if (stats.contrast < 8) return reject('low_contrast', stats);
  if (stats.sharpness < 4) return reject('blur', stats);

  // Sharpness saturates so highly textured or noisy frames do not always win.
  const detail = clamp(Math.log2(stats.sharpness / 2) / 4);
  const exposure = 1 - clamp(stats.shadows + stats.highlights);
  const contrast = clamp(stats.contrast / 50);
  const size = clamp(Math.min(width, height) / 1200);
  const quality = round(0.45 * detail + 0.25 * exposure + 0.15 * contrast + 0.15 * size);
  const hash = await differenceHash(data, info.width, info.height);
  return { ok: true, reason: null, width, height, quality, hash, ...stats };
}
