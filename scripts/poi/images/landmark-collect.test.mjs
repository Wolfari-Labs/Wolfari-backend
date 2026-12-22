import assert from 'node:assert/strict';
import test from 'node:test';
import { conflictingTerms } from './landmark-collect.mjs';
import { photosToStore } from './batch.mjs';
import { variantDigest } from './local-batch.mjs';

test('rejects noncommercial warnings even when public domain is asserted', () => {
  for (const text of [
    'chỉ dùng phi thương mại'.normalize('NFD'),
    'Not for commercial use',
    'non-commercial',
    'Không được sử dụng cho mục đích thương mại',
    'All rights reserved',
  ]) {
    assert.equal(
      conflictingTerms({ meta: { LicenseShortName: 'Public domain', ImageDescription: text } }),
      true,
    );
  }
  assert.equal(conflictingTerms({ description: 'A commercial port in Hải Phòng' }), false);
});
test('prior galleries remain ordered alongside the hero in national batches', () => {
  const row = {
    key: 'p1',
    hero: { sha256: 'old' },
    gallery: [{ sha256: 'second' }, { sha256: 'third' }],
  };
  const photos = photosToStore([row]);
  assert.deepEqual(
    photos.map((x) => [x.role, x.rank, x.photo.sha256]),
    [
      ['hero', 0, 'old'],
      ['gallery', 1, 'second'],
      ['gallery', 2, 'third'],
    ],
  );
  const entries = photos.flatMap(({ photo }) =>
    [320, 640, 1280].map((w) => [photo.sha256 + '/' + w + '.webp', photo.sha256]),
  );
  assert.equal(variantDigest(entries), variantDigest([...entries].reverse()));
  assert.notEqual(variantDigest(entries), variantDigest(entries.slice(0, -1)));
});
