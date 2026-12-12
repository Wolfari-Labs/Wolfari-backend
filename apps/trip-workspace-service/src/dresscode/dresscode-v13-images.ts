import { DRESSCODE_V13_DATA } from './dresscode-v13-data';
import { DRESSCODE_V13_IMAGE_SUPPLEMENTS } from './dresscode-v13-image-supplements';
import type { OutfitReferenceImage } from './outfit-assets';

export const DRESSCODE_V13_IMAGE_VERSION = 'references-20261210-r5';

/**
 * The user requested displaying supplied candidates as external references.
 * A visible reference is not an approved or Wolfari-owned production asset.
 * Keep the editorial dataset and its original review statuses intact.
 */
const supplied = DRESSCODE_V13_DATA.styles
  .filter((style) => style.image_candidate)
  .map((style) => ({
    style_id: style.id,
    url: style.image_candidate,
    source_url: style.image_source,
    attribution: new URL(style.image_source || style.image_candidate).hostname,
    usage_status: 'REFERENCE_ONLY' as const,
    review_status: 'source_supplied_pending_review',
    license_url: null,
    review_notes:
      'Ảnh tham khảo do bộ dữ liệu cung cấp; giữ trạng thái chưa duyệt của nguồn. ' +
      'Không xác nhận quyền sở hữu, quyền tái sử dụng hoặc mọi thành viên phải mặc như ảnh.',
  }));

const knownIds = new Set(DRESSCODE_V13_DATA.styles.map((style) => style.id));
const references = new Map<string, Readonly<OutfitReferenceImage>>();
for (const image of [...supplied, ...DRESSCODE_V13_IMAGE_SUPPLEMENTS]) {
  if (
    !knownIds.has(image.style_id) ||
    !image.url ||
    new URL(image.url).protocol !== 'https:' ||
    new URL(image.source_url).protocol !== 'https:' ||
    !image.attribution.trim() ||
    image.usage_status !== 'REFERENCE_ONLY'
  )
    throw new Error(`Invalid v13 reference image: ${image.style_id}`);
  references.set(
    image.style_id,
    Object.freeze({
      url: image.url,
      source_url: image.source_url,
      attribution: image.attribution,
      usage_status: image.usage_status,
      review_status: image.review_status,
      license_url: image.license_url,
      review_notes: image.review_notes,
    }),
  );
}

/** Source style IDs only: persistence-ID versioning belongs to the catalog. */
export function v13StyleReferenceImage(styleId: string): OutfitReferenceImage | null {
  const image = references.get(styleId);
  return image ? { ...image } : null;
}
