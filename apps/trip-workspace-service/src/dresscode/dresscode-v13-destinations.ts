export type DresscodeV13DestinationBinding = {
  provider: 'WOLFARI' | 'GEOAPIFY';
  provider_place_id: string;
  destination_id: string;
  observed_name: string;
  observed_category: string;
  reviewed_on: string;
  provenance: string;
};

// Exact, reviewed SAME records take precedence over localized display names.
const reviewed = [
  ['ba_be_pac_ngoi', 'nature_area', 'ov-55ab070c-bb52-4d17-a138-5fe8da576a88', 'Hồ Ba Bể'],
  ['ba_be_pac_ngoi', 'nature_area', 'ov-bc5fea0c-ed08-466e-ad0e-47b2048b23c4', 'Hồ Ba Bể'],
  [
    'ba_be_pac_ngoi',
    'nature_area',
    'ov-c336a26a-dd87-4506-a150-4939a0f683b3',
    'Hồ Ba Bể, Bắc Kan - Thiên đường Hạ giới',
  ],
  [
    'ba_na_french_village',
    'theme_park',
    'ov-70e7ad4a-02ec-45dd-8842-3b4f580cb8e2',
    'Làng Pháp (French Village)',
  ],
  [
    'ba_na_french_village',
    'theme_park',
    'ov-a51e626d-f85c-4814-aab8-4b95b6a9ae14',
    'Làng Pháp - Bà Nà Hills',
  ],
  ['ban_gioc', 'waterfall', 'ov-7ce40266-8994-47b5-b237-7948e6b2d3c1', 'Ban Gioc Falls'],
  ['ban_gioc', 'waterfall', 'ov-8b4f028c-238b-48f9-aca5-46291e9f40d6', 'Detian – Ban Gioc Falls'],
  ['ban_gioc', 'waterfall', 'ov-8c2baac8-776c-4bb9-8ddd-c16395ea3aee', 'Detian – Ban Gioc Falls'],
  [
    'ban_gioc',
    'waterfall',
    'ov-95138dee-7c02-4bb2-9c15-c3ac3b50027c',
    'Thác Bản Giốc Cao Bằng, Việt Nam',
  ],
  ['ban_gioc', 'waterfall', 'ov-a9a9784c-6f30-467c-b11a-2c2190898a29', 'Thác Bản Giốc, Cao Bằng'],
  [
    'ban_gioc',
    'waterfall',
    'ov-ee89152a-ee22-4d47-97bd-f9d5432be3ee',
    'Thác Bản Giốc, Cao Bằng, Việt Nam',
  ],
  ['hoi_an_old_town', 'old_quarter', 'dn-pho-co-hoi-an', 'Phố cổ Hội An'],
  ['hoi_an_old_town', 'old_quarter', 'ov-9f4c30c3-438d-434e-854e-d28776c9174d', 'Phố Cổ Hội An'],
  ['hoi_an_old_town', 'old_quarter', 'ov-c6c0af2c-f66d-4ded-b18c-80afea48c663', 'Phố Cổ Hội An'],
  [
    'hoi_an_old_town',
    'old_quarter',
    'ov-f03315c5-4f50-45c8-9591-f94ea29e73eb',
    'Phố Cổ Hội An, Đà Nẵng',
  ],
  ['hue_dai_noi', 'historic', 'ov-386b0ff9-3b48-46fd-83f7-9fd71832901d', 'Đại Nội Huế'],
  ['hue_dai_noi', 'historic', 'ov-ed46596b-8308-487f-bbdd-6cf3a16f2730', 'Imperial Hue'],
  ['hue_dai_noi', 'historic', 'ov-ed5d9f0f-f2e7-4eaf-af0a-42d6f23a411f', 'Imperial City of Hue'],
  [
    'lo_lo_chai',
    'craft_village',
    'ov-0647b068-ed9d-4443-b22e-a0588bcb4eb9',
    'Di tích lịch sử Lô Lô Chải',
  ],
  ['lo_lo_chai', 'craft_village', 'ov-e6f3e95d-96fd-43e6-9ea1-816a8e6a55b2', 'Thôn Lô Lô Chải'],
] as const;
export const DRESSCODE_V13_DESTINATION_BINDINGS: readonly DresscodeV13DestinationBinding[] = [
  ...reviewed.map(([destination_id, observed_category, provider_place_id, observed_name]) => ({
    provider: 'WOLFARI' as const,
    provider_place_id,
    destination_id,
    observed_name,
    observed_category,
    reviewed_on: '2026-12-23',
    provenance: 'data/poi/curation/members.csv; SAME',
  })),
  ...(
    [
      [
        'Hoàng Thành Huế',
        '51a6fcb50600e55a4059be0d9c960e783040f00103f901e943ed3401000000920313486fc3a06e67205468c3a06e68204875e1babf',
      ],
      [
        'Ngọ Môn',
        '515ed233a40fe55a405989b4741eba773040f00102f9019a8b4a0a0000000092030a4e67e1bb8d204dc3b46e',
      ],
    ] as const
  ).map(([observed_name, provider_place_id]) => ({
    provider: 'GEOAPIFY' as const,
    provider_place_id,
    observed_name,
    destination_id: 'hue_dai_noi',
    observed_category: 'historic',
    reviewed_on: '2026-12-28',
    provenance: 'Geoapify Places; Phường Phú Xuân, Huế',
  })),
];

// Preserve the imported catalogue, but exclude these two destinations from automatic matching.
export const DISABLED_DESTINATIONS = ['da_lat_cau_dat', 'mui_ne_bau_trang'] as const;

// Match a complete POI name and corroborate it with a locality in its saved address.
// Separate rules for sites in the same editorial group avoid crossing localities.
export const DESTINATION_RULES: readonly [string, RegExp, RegExp][] = [
  [
    'hue_dai_noi',
    /^(dai noi|hoang thanh|cong ngo mon|ngo mon|imperial city|imperial citadel|meridian gate)( (of )?hue)?$/,
    /\b(hue|phuong phu xuan)\b/,
  ],
  [
    'hoi_an_old_town',
    /^(pho co hoi an|do thi co hoi an|hoi an (ancient|old) town)$/,
    /\b(hoi an|quang nam|da nang)\b/,
  ],
  [
    'ba_na_french_village',
    /^(lang phap|french village)( ba na( hills)?)?$/,
    /\b(ba na|hoa vang|da nang)\b/,
  ],
  [
    'sa_pa_cat_cat',
    /^(ban cat cat|lang cat cat|cat cat village|cat cat)$/,
    /\b(sa pa|sapa|lao cai)\b/,
  ],
  ['sa_pa_ta_phin', /^(ban ta phin|ta phin village|ta phin)$/, /\b(sa pa|sapa|lao cai)\b/],
  [
    'lo_lo_chai',
    /^(ban |thon |lang )?lo lo chai( village)?$/,
    /\b(lung cu|dong van|ha giang|tuyen quang)\b/,
  ],
  ['mai_chau_ban_lac', /^(ban lac( [12])?|lac village)( mai chau)?$/, /\b(mai chau|chieng chau)\b/],
  [
    'moc_chau_thai_village',
    /^(ban (nguoi thai|thai|ang)|thai village)( moc chau)?$/,
    /\bmoc chau\b/,
  ],
  [
    'ba_be_pac_ngoi',
    /^(ho ba be|ba be lake|ban pac ngoi|pac ngoi village|pac ngoi)$/,
    /\b(ba be|bac kan|nam mau|thai nguyen)\b/,
  ],
  [
    'ban_gioc',
    /^(thac ban gioc|ban gioc (waterfall|falls)|detian ban gioc falls)( cao bang)?$/,
    /\b(cao bang|trung khanh|dam thuy)\b/,
  ],
  [
    'ako_dhong',
    /^(buon )?a ?ko d(h|r)?ong( village)?$/,
    /\b(buon ma thuot|buon me thuot|dak lak)\b/,
  ],
  ['ta_lang_tay_giang', /^(lang ta lang|thon ta lang|ta lang village|ta lang)$/, /\btay giang\b/],
  ['som_rong', /^(chua (botum vong sa )?som rong|som rong pagoda)$/, /\b(soc trang|can tho)\b/],
  [
    'po_klong_garai',
    /^(thap (cham )?)?po k?long ga ?rai( towers?)?$/,
    /\b(phan rang|thap cham|ninh thuan|do vinh)\b/,
  ],
  [
    'hoi_lim',
    /^(hoi lim|le hoi lim|doi lim|lim festival|lang quan ho( viem xa| diem)?)$/,
    /\b(bac ninh|tien du)\b/,
  ],
  [
    'mekong_con_son_thoi_son',
    /^(con son|khu du lich con son|con son islet)$/,
    /\b(can tho|binh thuy)\b/,
  ],
  [
    'mekong_con_son_thoi_son',
    /^(con (thoi son|lan)|cu lao thoi son|thoi son islet)$/,
    /\b(my tho|tien giang|thoi son)\b/,
  ],
  [
    'tam_coc',
    /^(tam coc( bich dong)?|ben (thuyen|do) tam coc|tam coc boat wharf)$/,
    /\b(ninh binh|hoa lu|ninh hai)\b/,
  ],
  [
    'phu_quoc_beach',
    /^(bai (bien )?(sao|khem|kem|truong|dai|ong lang|vung bau|ganh dau|bien phu quoc)|(sao|khem|long|ong lang|phu quoc) beach)( phu quoc)?$/,
    /\bphu quoc\b/,
  ],
];

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export function v13DestinationIdForPlace(
  provider: string | null | undefined,
  providerPlaceId: string | null | undefined,
  name?: string | null,
  address?: string | null,
): string | null {
  if ((provider !== 'WOLFARI' && provider !== 'GEOAPIFY') || !providerPlaceId?.trim()) return null;
  const exact = DRESSCODE_V13_DESTINATION_BINDINGS.find(
    (row) => row.provider === provider && row.provider_place_id === providerPlaceId,
  );
  if (exact) return exact.destination_id;
  if (!name || !address || providerPlaceId === 'dn-ba-na-hills') return null;
  const label = normalize(name);
  const formatted = normalize(address);
  const locality = formatted.startsWith(label + ' ')
    ? formatted.slice(label.length + 1)
    : formatted;
  if (formatted === label) return null;
  return (
    DESTINATION_RULES.find(([, alias, area]) => alias.test(label) && area.test(locality))?.[0] ??
    null
  );
}
