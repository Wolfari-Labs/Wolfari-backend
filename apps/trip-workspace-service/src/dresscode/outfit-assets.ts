import { CONCEPT_CATALOG_DATA } from './concept-catalog-data';

export type OutfitReferenceImage = {
  url: string | null;
  source_url: string;
  attribution: string;
  usage_status: 'REFERENCE_ONLY' | 'LINK_ONLY';
  review_status: string;
  license_url: string | null;
  review_notes?: string;
};

/**
 * User-supplied reference images from Wolfari_Bang_Quy_Tac_Va_Anh_Goi_Y.md.
 * These are external references, not Wolfari-owned or licensed production assets.
 * The image illustrates the garment type; it never specifies the voted colour.
 */
const LEGACY_OUTFIT_ASSETS = {
  'ao-dai': {
    url: 'https://www.lavender.com.vn/wp-content/uploads/tao-dang-chup-anh-ao-dai-nhom-dep-cung-ban-be-trend-2025-1024x683.jpg',
    source_url:
      'https://www.lavender.com.vn/wp-content/uploads/tao-dang-chup-anh-ao-dai-nhom-dep-cung-ban-be-trend-2025-1024x683.jpg',
    attribution: 'Lavender',
    usage_status: 'REFERENCE_ONLY',
  },
  'ao-ngu-than': {
    url: 'https://vstatic.vietnam.vn/vietnam/resource/IMAGE/2025/1/19/a7cca112dd57416797d45d28ba59fda8',
    source_url:
      'https://www.vietnam.vn/en/gioi-tre-thich-thu-mac-ao-ngu-than-tham-quan-bao-tang-nghin-ty-tai-ha-noi',
    attribution: 'Vietnam.vn',
    usage_status: 'REFERENCE_ONLY',
  },
  'ao-ba-ba': {
    url: 'https://js0fpsb45jobj.vcdn.cloud/storage/upload/media/tin-tuc-onpage/tao-dang-voi-ao-ba-ba/tao-dang-voi-ao-ba-ba-022-4.jpg',
    source_url: 'https://gumac.vn/tin-tuc/tao-dang-voi-ao-ba-ba',
    attribution: 'GUMAC',
    usage_status: 'REFERENCE_ONLY',
  },
  'ao-tu-than': {
    url: 'https://namtuyen.com/upload/baiviet/aodainamtuyendonghanhcunglehoithanhnientocxanhvatao20256-1-4058.jpg',
    source_url: 'https://namtuyen.com/ao-tu-than-ve-dep-truyen-thong-cua-nguoi-phu-nu-viet-nam',
    attribution: 'Áo dài Nam Tuyên',
    usage_status: 'REFERENCE_ONLY',
  },
  'ao-nhat-binh': {
    url: 'https://www.vietnamairlines.com/content/dam/legacy-site-assets/SEO-images/2025%20SEO/Traffic%20TV/traditional-vietnamese-dress/ao-nhat-binh-once-reserved-for-royal-women-during-the-nguyen-dynasty_1.jpg?width=480',
    source_url:
      'https://www.vietnamairlines.com/tw/zh-tw/plan-book/travel/travel-guide/traditional-vietnamese-dress',
    attribution: 'Vietnam Airlines',
    usage_status: 'REFERENCE_ONLY',
  },
  'thai-traditional': {
    url: 'https://pystravel.vn/_next/image?q=75&url=https%3A%2F%2Fbooking.pystravel.vn%2Fuploads%2Fposts%2Falbums%2F18064%2F7a91866937661c75caca79ab953d51d4.png&w=1920',
    source_url: 'https://pystravel.vn/tin/18064-du-lich-ban-lac-mai-chau.html',
    attribution: 'PYS Travel',
    usage_status: 'REFERENCE_ONLY',
  },
  'red-dao-traditional': {
    url: 'https://maichauhideaway.com/Data/Sites/1/media/tin-tuc/%E1%BA%A3nh-b%C3%A0i-vi%E1%BA%BFt/t5-2025/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao-(2).png',
    source_url:
      'https://maichauhideaway.com/Data/Sites/1/media/tin-tuc/%E1%BA%A3nh-b%C3%A0i-vi%E1%BA%BFt/t5-2025/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao-(2).png',
    attribution: 'Mai Châu Hideaway',
    usage_status: 'REFERENCE_ONLY',
  },
  'ao-tac': {
    url: 'https://www.namtuyen.com/upload/baiviet/viet-phuc-ao-dai-truyen-thong-nam-tuyen-cho-cap-doi-12-6632.jpg',
    source_url: 'https://www.namtuyen.com/ao-dai-cap-ngu-than-tay-thung-truyen-thong',
    attribution: 'Áo dài Nam Tuyên',
    usage_status: 'REFERENCE_ONLY',
  },
  'tay-traditional': {
    url: 'https://media.baocaobang.vn/upload/image/202508/medium/142399_cac_ban_nho_mac_trang_phuc_dan_toc_tay_chup_anh_tai_diem_du_lich_me_farmstay_19233327.jpg',
    source_url: 'https://baocaobang.vn/dich-vu-thue-do-check-in-tai-cac-diem-du-lich-3179841.html',
    attribution: 'Báo Cao Bằng',
    usage_status: 'REFERENCE_ONLY',
  },
  'ede-traditional': {
    url: 'https://images.vietnam.travel/inline-images/ethnic%20minorities%20vietnam_.jpg',
    source_url: 'https://vietnam.travel/vi/things-to-do/vietnam-traditional-dress-ethnic-groups/',
    attribution: 'Vietnam Tourism',
    usage_status: 'REFERENCE_ONLY',
  },
  'co-ba-sai-gon': {
    url: 'https://loveaodai.com/wp-content/uploads/2025/02/Ao-dai-mau-9-min.jpg',
    source_url: 'https://loveaodai.com/bao-gia-chup-hinh-ao-dai-co-ba-sai-gon-love-ao-dai/',
    attribution: 'Love Áo Dài',
    usage_status: 'REFERENCE_ONLY',
  },
  'european-debay': {
    url: 'https://visitdanang.travel/google_docs_media/post/post-9596/AD_4nXedb6BYIKenwr6WXT-oYzjzDYT8FVODbjX_To_8zqQ-TZyDYVewim6hB_ipr7jTgpkGohWnLl5FJSp5jiSoF7a90uf4oG1vIo3vq0lvKgig4-kd-daBDXYvK64NjwQkwd6zSUUkndZ5Z8jOLyRIxBF7Ni3_ky9RbFl4bpKIL9RKeVT2gm4=s2048.jpg',
    source_url:
      'https://visitdanang.travel/vi/goc-song-ao-ba-na-hills-mua-he-check-in-dep-me-ly-9596',
    attribution: 'Visit Da Nang',
    usage_status: 'REFERENCE_ONLY',
  },
  'breton-navy': {
    url: 'https://us.saint-james.com/cdn/shop/files/9858_FA-MARINE-NEIGE-E-shop-BD-03.jpg?width=1400',
    source_url:
      'https://us.saint-james.com/products/minquiers-modern-authentic-breton-stripe-shirt-soft-cotton-men-fit-navy-white',
    attribution: 'Saint James',
    usage_status: 'REFERENCE_ONLY',
  },
  denim: {
    url: 'https://us.saint-james.com/cdn/shop/files/9858_FA-MARINE-NEIGE-E-shop-BD-08.jpg?width=1400',
    source_url:
      'https://us.saint-james.com/products/minquiers-modern-authentic-breton-stripe-shirt-soft-cotton-men-fit-navy-white',
    attribution: 'Saint James — phối jeans',
    usage_status: 'REFERENCE_ONLY',
  },
  trekking: {
    url: 'https://goldentrekkingtours.com/storage/file_manager/1742532279_4-days-hoang-su-phi-hiking-experience%20%281%29.jpg',
    source_url: 'https://goldentrekkingtours.com/tour/4-days-hoang-su-phi-hiking-experience',
    attribution: 'Golden Trekking Tours',
    usage_status: 'REFERENCE_ONLY',
  },
} as const;

/**
 * Only Pexels candidates with their supplied licence reference are embeddable
 * reference previews. They remain pending review, never approved/owned assets.
 * Other sources are links only until reuse permission has been established.
 */
export const OUTFIT_ASSETS: Readonly<Record<string, OutfitReferenceImage>> = Object.freeze({
  ...Object.fromEntries(
    Object.entries(LEGACY_OUTFIT_ASSETS).map(([id, image]) => [
      id,
      {
        ...image,
        review_status: 'legacy_reference_only',
        license_url: null,
      },
    ]),
  ),
  ...Object.fromEntries(
    CONCEPT_CATALOG_DATA.concepts
      .map((concept) => {
        const image = concept.image;
        if (!image) return [concept.id, null];
        const previewAllowed =
          image.provider === 'Pexels' &&
          image.license_url === 'https://www.pexels.com/license/' &&
          image.type === 'external_reference';
        return [
          concept.id,
          {
            url: previewAllowed ? image.preview_url : null,
            source_url: image.source_page_url,
            attribution: [image.photographer, image.provider].filter(Boolean).join(' · '),
            usage_status: previewAllowed ? 'REFERENCE_ONLY' : 'LINK_ONLY',
            review_status: image.review_status,
            license_url: image.license_url,
            review_notes: [image.review_notes_vi, image.rights_note_vi].filter(Boolean).join(' '),
          },
        ];
      })
      .filter((entry) => entry[1] !== null),
  ),
});
