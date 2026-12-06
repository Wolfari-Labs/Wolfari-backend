/** Report tables 4.2–4.4. These are editorial starting points, not validated optima. */
export const PALETTE_VERSION = 'wolfari-report-v1';
export const BASE_MODEL_VERSION = 'ahp-d2-w1-v1';
export const RANKING_VERSION = 'dresscode-dw-v1';

export type EvidenceLevel = 'T' | 'G' | 'D';
export type EvidenceStatus = 'active' | 'needs_review' | 'retired';
export interface Color {
  id: string;
  name_vi: string;
  hex: string;
  hex_source_url: string | null;
  palette_version: string;
}
export interface EvidenceSource {
  id: string;
  source_name: string;
  source_url: string | null;
  source_type: 'empirical_research' | 'expert_guidance' | 'style_article' | 'hex_convention';
  applicability: string;
  reviewed_at: string | null;
  status: EvidenceStatus;
}
export interface Evidence {
  context_key: string;
  activity_type: string | null;
  color_id: string;
  priority: 'PRIMARY' | 'ALTERNATIVE';
  evidence_level: EvidenceLevel;
  source_id: string;
  purpose: string;
  status: EvidenceStatus;
}
const colors = [
  ['black', 'Đen', '#111111'],
  ['cream', 'Kem', '#F5ECD7'],
  ['camel', 'Camel', '#C19A6B'],
  ['light_gray', 'Xám nhạt', '#D1D5DB'],
  ['lavender', 'Tím lavender', '#BDB2FF'],
  ['firebrick', 'Đỏ chu sa', '#B22222'],
  ['aqua', 'Xanh ngọc', '#A8DADC'],
  ['wine', 'Đỏ rượu', '#722F37'],
  ['white', 'Trắng', '#FFFFFF'],
  ['navy', 'Navy', '#1E3A5F'],
  ['red', 'Đỏ', '#DC2626'],
  ['cobalt', 'Xanh cobalt', '#2563EB'],
  ['burgundy', 'Burgundy', '#800020'],
  ['denim', 'Xanh denim', '#4A6FA5'],
  ['coral', 'San hô', '#FF7F50'],
  ['sun_yellow', 'Vàng nắng', '#F4C430'],
  ['beige', 'Be', '#D4B896'],
  ['mustard', 'Vàng mustard', '#D4A017'],
  ['olive', 'Olive', '#6B7C4A'],
  ['sky_blue', 'Xanh thủy', '#6CB4EE'],
  ['terracotta', 'Cam đất', '#C66E3A'],
  ['gray', 'Xám', '#9CA3AF'],
  ['gold', 'Vàng ánh kim', '#D4AF37'],
  ['neon_orange', 'Cam nổi bật', '#FF6C11'],
  ['neon_yellow', 'Vàng nổi bật', '#FFFF00'],
  ['neon_pink', 'Hồng nổi bật', '#EA4893'],
  ['hot_pink', 'Hồng đậm', '#FF1493'],
  ['blush', 'Hồng phấn', '#F4B8C1'],
  ['brown', 'Nâu', '#6B4226'],
  ['sage', 'Xanh sage', '#8FBC8F'],
  ['ivory', 'Trắng kem', '#FFF8DC'],
  ['burnt_orange', 'Cam đất đậm', '#C2410C'],
  ['pale_yellow', 'Vàng nhạt', '#FFD580'],
  ['pale_pink', 'Hồng phấn nhạt', '#F8B4C4'],
] as const;

// HEX comes from the supplied Wolfari report. A specific external HEX source was not supplied.
export const SEED_COLORS: Color[] = colors.map(([id, name_vi, hex]) => ({
  id,
  name_vi,
  hex,
  hex_source_url: null,
  palette_version: PALETTE_VERSION,
}));

const source = (
  id: string,
  source_name: string,
  applicability: string,
  source_url: string | null = null,
  source_type: EvidenceSource['source_type'] = 'style_article',
): EvidenceSource => ({
  id,
  source_name,
  source_url,
  source_type,
  applicability,
  reviewed_at: null,
  status: 'needs_review',
});
export const SEED_SOURCES: EvidenceSource[] = [
  source('choose_art', 'ChooseMyFashion – Art Gallery', 'gallery; museum by analogy'),
  source(
    'gaonau_heritage',
    'Gạo Nâu – Di tích Huế, Hội An',
    'historic, old_quarter, craft_village, bridge',
  ),
  source('organizing_travel', 'Organizing.TV – Travel Color Palette', 'general travel palette'),
  source(
    'holiday_scenic',
    'Book Holiday Photos – Scenic Photos',
    'scenic photographs; not clothing safety',
  ),
  source('choose_fall', 'ChooseMyFashion – Fall Foliage', 'autumn photographs; park by analogy'),
  source('uniqlo_beach', 'UNIQLO – Đi biển', 'beach style'),
  source(
    'vna_temple',
    'Vietnam Airlines – Chùa Tam Chúc',
    'temple style; venue rules must be checked separately',
  ),
  source('patpat_zoo', 'PatPat – Zoo Outfits', 'zoo; not aquarium'),
  source('macgi_park', 'Macgi – Theme Park Outfits', 'theme park and group photographs'),
  source('cao_market', 'Cáo Experiences – Market Tour', 'market and food street'),
  source(
    'choose_night',
    'ChooseMyFashion – Concert Outfits, Night Out',
    'performance and nightlife',
  ),
  source(
    'cleveland_water',
    'Cleveland Clinic – Swimsuit Visibility',
    'water visibility guidance; HEX is not certified safety equipment',
    'https://health.clevelandclinic.org/swimsuit-colors-in-water',
    'expert_guidance',
  ),
  source('ivae_cave', 'IVAE Studios – Cenote Photography', 'cave photography by analogy'),
  source(
    'nps_essentials',
    'US National Park Service – Ten Essentials',
    'outdoor visibility and protective equipment; not certified by HEX',
    'https://www.nps.gov/articles/10essentials.htm',
    'expert_guidance',
  ),
  source('choose_date', 'ChooseMyFashion – Date Night', 'restaurant style'),
  source('vogue_coffee', 'Vogue – Coffeecore, Coffee Date', 'cafe style'),
  source('choose_resort', 'ChooseMyFashion – Resort Wear', 'accommodation style'),
  source('choose_neutral', 'ChooseMyFashion – Neutral Outfits', 'general style fallback'),
  source('choose_spa', 'ChooseMyFashion – Spa Day', 'wellness style'),
  source(
    'choose_travel',
    'ChooseMyFashion – Travel Outfit',
    'transport and traveler service style',
  ),
  source(
    'ichinose_2024',
    'Ichinose, Pan and Yoshida (2024)',
    'same-design textile surface temperature under solar radiation; no UPF or body-temperature inference',
    'https://doi.org/10.1007/s00484-024-02726-1',
    'empirical_research',
  ),
  source('choose_rain', 'ChooseMyFashion – Rainy Day', 'urban rain style'),
  source(
    'organizing_cold',
    'Organizing.TV – Cold City Travel',
    'cold-weather style; no color-based insulation claim',
  ),
  source('gaonau_night', 'Gạo Nâu – Hội An đèn lồng đêm', 'night photographs, not general weather'),
];

type PaletteRow = readonly [string, readonly string[], string, EvidenceLevel];
const contexts: PaletteRow[] = [
  ['museum', ['black', 'cream', 'camel', 'light_gray'], 'choose_art', 'G'],
  ['historic', ['lavender', 'firebrick', 'aqua', 'wine'], 'gaonau_heritage', 'T'],
  ['attraction', ['cream', 'white', 'navy'], 'organizing_travel', 'D'],
  ['viewpoint', ['white', 'red', 'cream', 'cobalt'], 'holiday_scenic', 'T'],
  ['park', ['cream', 'burgundy', 'navy', 'denim'], 'choose_fall', 'G'],
  ['beach', ['white', 'coral', 'sun_yellow', 'navy'], 'uniqlo_beach', 'T'],
  ['temple', ['white', 'cream', 'beige', 'aqua'], 'vna_temple', 'T'],
  ['gallery', ['black', 'cream', 'camel', 'light_gray'], 'choose_art', 'T'],
  ['zoo', ['white', 'red', 'mustard', 'coral'], 'patpat_zoo', 'T'],
  ['theme_park', ['coral', 'white', 'navy', 'olive'], 'macgi_park', 'T'],
  ['old_quarter', ['aqua', 'lavender', 'sky_blue', 'white'], 'gaonau_heritage', 'T'],
  ['craft_village', ['cream', 'aqua', 'terracotta'], 'gaonau_heritage', 'G'],
  ['market', ['navy', 'black', 'denim', 'gray'], 'cao_market', 'T'],
  ['nature_area', ['white', 'red', 'cream', 'coral'], 'holiday_scenic', 'G'],
  ['performance_venue', ['black', 'burgundy', 'white', 'gold'], 'choose_night', 'T'],
  ['water_park', ['neon_orange', 'neon_yellow', 'neon_pink'], 'cleveland_water', 'T'],
  ['playground', ['coral', 'white', 'sun_yellow'], 'macgi_park', 'G'],
  ['walking_street', ['navy', 'white', 'cream', 'camel'], 'organizing_travel', 'G'],
  ['bridge', ['lavender', 'hot_pink', 'aqua'], 'gaonau_heritage', 'T'],
  ['cave', ['cream', 'white', 'blush'], 'ivae_cave', 'G'],
  ['waterfall', ['red', 'white', 'cream', 'coral'], 'holiday_scenic', 'G'],
  ['campground', ['olive', 'cream', 'mustard', 'camel'], 'organizing_travel', 'G'],
  ['trailhead', ['neon_orange', 'neon_yellow', 'red'], 'nps_essentials', 'T'],
  ['restaurant', ['black', 'burgundy', 'navy', 'cream'], 'choose_date', 'G'],
  ['food_street', ['navy', 'black', 'gray'], 'cao_market', 'G'],
  ['cafe', ['beige', 'brown', 'cream', 'blush'], 'vogue_coffee', 'T'],
  ['accommodation', ['cream', 'white', 'camel', 'black'], 'choose_resort', 'G'],
  ['bar_nightlife', ['black', 'burgundy', 'gold'], 'choose_night', 'T'],
  ['shopping', ['navy', 'white', 'beige', 'black'], 'choose_neutral', 'D'],
  ['entertainment', ['coral', 'white', 'blush', 'navy'], 'macgi_park', 'G'],
  ['sports_recreation', ['navy', 'white', 'black', 'gray'], 'choose_neutral', 'D'],
  ['wellness', ['cream', 'beige', 'sage'], 'choose_spa', 'D'],
  ['transport_hub', ['navy', 'gray', 'black', 'white'], 'choose_travel', 'D'],
  ['traveler_service', ['navy', 'cream', 'white'], 'choose_travel', 'D'],
  ['other', ['cream', 'navy', 'white'], 'choose_neutral', 'D'],
];
const weather: PaletteRow[] = [
  ['HOT_SUNNY', ['white', 'ivory', 'beige', 'light_gray'], 'ichinose_2024', 'T'],
  ['BRIGHT_PHOTO', ['coral', 'firebrick', 'sun_yellow'], 'holiday_scenic', 'G'],
  ['MILD', ['cream', 'navy', 'camel', 'sage'], 'organizing_travel', 'D'],
  ['OVERCAST_PHOTO', ['cobalt', 'coral', 'mustard', 'red'], 'holiday_scenic', 'G'],
  ['URBAN_RAIN', ['navy', 'black', 'gray'], 'choose_rain', 'D'],
  ['LOW_VISIBILITY', ['neon_orange', 'neon_yellow', 'neon_pink'], 'nps_essentials', 'G'],
  ['COLD', ['burgundy', 'navy', 'camel', 'burnt_orange'], 'organizing_cold', 'D'],
  ['SNOW_PHOTO', ['red', 'cobalt', 'mustard'], 'holiday_scenic', 'G'],
  ['NIGHT_PHOTO', ['ivory', 'pale_yellow', 'pale_pink'], 'gaonau_night', 'T'],
];
function evidence(rows: PaletteRow[], weatherRows = false): Evidence[] {
  return rows.flatMap(([context_key, ids, source_id, evidence_level]) =>
    ids.map((color_id, i) => ({
      context_key,
      color_id,
      source_id,
      evidence_level,
      activity_type: null,
      priority: i === 0 ? ('PRIMARY' as const) : ('ALTERNATIVE' as const),
      purpose: weatherRows && context_key.endsWith('_PHOTO') ? 'PHOTOGRAPHY' : 'GENERAL',
      status: 'needs_review' as const,
    })),
  );
}
export const SEED_CONTEXT_EVIDENCE = evidence(contexts);
export const SEED_WEATHER_EVIDENCE = evidence(weather, true);
