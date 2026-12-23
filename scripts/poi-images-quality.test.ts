import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { inspectImage, nearDuplicate } from './poi/images/quality.mjs';

const sharp = createRequire(new URL('../apps/finance-service/package.json', import.meta.url))(
  'sharp',
);

// A deterministic pattern with both hard, fine detail and large regions of different luminance.
function scene(width = 1280, height = 800) {
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tile = (Math.floor((9 * x) / width) * 13 + Math.floor((8 * y) / height) * 7) % 19;
      pixels[y * width + x] = 20 + tile * 9 + (((x >> 3) + (y >> 3)) % 2) * 48;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 1 } });
}

describe('POI image pixel quality', () => {
  it('rejects an empty or invalid response and a JPEG truncated after its header', async () => {
    const jpeg = await scene().jpeg().toBuffer();
    for (const bad of [
      Buffer.alloc(0),
      Buffer.from('<html>429</html>'),
      jpeg.subarray(0, Math.floor(jpeg.length / 2)),
    ]) {
      expect(await inspectImage(bad)).toMatchObject({
        ok: false,
        reason: 'decode',
        quality: 0,
        hash: '',
      });
    }
  });

  it('checks the decoded format, ignores vector files and never enlarges a tiny download', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"></svg>',
    );
    expect(await inspectImage(svg)).toMatchObject({ ok: false, reason: 'unsupported' });
    const tiny = await scene(1280, 599).webp().toBuffer();
    expect(await inspectImage(tiny)).toMatchObject({
      ok: false,
      reason: 'too_small',
      width: 1280,
      height: 599,
    });
  });

  it('allows a 1280×640 thumbnail of a 2:1 hero and reports the actual oriented dimensions', async () => {
    const bytes = await scene(640, 1280).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const photo = await inspectImage(bytes);
    expect(photo).toMatchObject({ ok: true, reason: null, width: 1280, height: 640 });
    expect(photo.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(photo.quality).toBeGreaterThan(0);
    expect(photo.quality).toBeLessThanOrEqual(1);
  });

  it.each([
    ['black', 'underexposed'],
    ['white', 'overexposed'],
    ['#707070', 'low_contrast'],
  ])('rejects a flat %s frame', async (background, reason) => {
    const bytes = await sharp({ create: { width: 1024, height: 768, channels: 3, background } })
      .png()
      .toBuffer();
    expect(await inspectImage(bytes)).toMatchObject({ ok: false, reason, hash: '', quality: 0 });
  });

  it('retains bright detail against a night sky', async () => {
    const sky = await scene().linear(0.07, 4).png().toBuffer();
    const bytes = await sharp(sky)
      .composite([{ input: await scene(140, 200).png().toBuffer(), gravity: 'center' }])
      .jpeg()
      .toBuffer();
    expect(await inspectImage(bytes)).toMatchObject({ ok: true, reason: null });
  });

  it('prefers detail to softness, and drops severe blur even in high-contrast scenes', async () => {
    const clear = await inspectImage(await scene().jpeg().toBuffer());
    const soft = await inspectImage(await scene().blur(1.5).jpeg().toBuffer());
    const blurred = await inspectImage(await scene().blur(14).jpeg().toBuffer());
    expect(clear.ok).toBe(true);
    expect(soft.ok).toBe(true);
    expect(clear.quality).toBeGreaterThan(soft.quality);
    expect(blurred).toMatchObject({ ok: false, reason: 'blur' });
  });

  it('recognises a recompressed resize while preserving a different composition', async () => {
    const original = await inspectImage(await scene().png().toBuffer());
    const resized = await inspectImage(await scene().resize(1024).jpeg({ quality: 75 }).toBuffer());
    const mirrored = await inspectImage(await scene().flop().webp().toBuffer());
    expect(nearDuplicate(original.hash, resized.hash)).toBe(true);
    expect(nearDuplicate(original.hash, mirrored.hash)).toBe(false);
  });

  it('requires two valid 64-bit hashes and respects the 5-bit Hamming threshold', () => {
    const zero = '0000000000000000';
    expect(nearDuplicate(zero, zero)).toBe(true);
    expect(nearDuplicate(zero, 'F000000000000001')).toBe(true);
    expect(nearDuplicate(zero, 'F000000000000003')).toBe(false);
    expect(nearDuplicate('', '')).toBe(false);
    expect(nearDuplicate(zero, 'wrong')).toBe(false);
    expect(nearDuplicate(zero, null)).toBe(false);
  });
});
