export type DresscodeV13DestinationBinding = {
  provider: 'WOLFARI';
  provider_place_id: string;
  destination_id: string;
  observed_name: string;
  observed_category: string;
  reviewed_on: string;
  provenance: string;
};

/**
 * Offline reviewed identities from the active local POI snapshot
 * golden-danang-20261130-0117 and data/poi/danang_golden.csv.
 * Runtime resolution compares provider IDs only; names are review evidence.
 */
export const DRESSCODE_V13_DESTINATION_BINDINGS: readonly DresscodeV13DestinationBinding[] = [
  {
    provider: 'WOLFARI',
    provider_place_id: 'dn-pho-co-hoi-an',
    destination_id: 'hoi_an_old_town',
    observed_name: 'Phố cổ Hội An',
    observed_category: 'old_quarter',
    reviewed_on: '2026-12-10',
    provenance: 'data/poi/danang_golden.csv; active POI snapshot golden-danang-20261130-0117',
  },
];

/**
 * No exact stable POI identity was verified for these editorial destinations.
 * A broader park, city or province must not inherit a subplace's cultural mapping.
 * In particular dn-ba-na-hills identifies the park/cable-car-base pin, not Làng Pháp.
 */
export const DRESSCODE_V13_UNBOUND_DESTINATION_IDS = [
  'hue_dai_noi',
  'ba_na_french_village',
  'sa_pa_cat_cat',
  'sa_pa_ta_phin',
  'lo_lo_chai',
  'mai_chau_ban_lac',
  'moc_chau_thai_village',
  'ba_be_pac_ngoi',
  'ban_gioc',
  'ako_dhong',
  'ta_lang_tay_giang',
  'som_rong',
  'po_klong_garai',
  'mui_ne_bau_trang',
  'hoi_lim',
  'mekong_con_son_thoi_son',
  'da_lat_cau_dat',
  'tam_coc',
  'phu_quoc_beach',
] as const;

export function v13DestinationIdForPlace(
  provider: string | null | undefined,
  providerPlaceId: string | null | undefined,
): string | null {
  if (!provider || !providerPlaceId) return null;
  return (
    DRESSCODE_V13_DESTINATION_BINDINGS.find(
      (binding) => binding.provider === provider && binding.provider_place_id === providerPlaceId,
    )?.destination_id ?? null
  );
}
