export type Airport = Readonly<{
  code: string;
  name: string;
  city: string;
  aliases: readonly string[];
  timezone: string;
}>;

/**
 * Vietnam's civil passenger airports, for search by place name and for the local departure day.
 * IATA codes checked on 2026-12-22 against en.wikipedia.org/wiki/List_of_airports_in_Vietnam
 * (civil list, without the Vung Tau heliport and the unopened Long Thanh). Aliases are places
 * people look for, including province names from before the 2025 merger.
 */
const VIETNAM: readonly (readonly [string, string, string, readonly string[]])[] = [
  ['HAN', 'Nội Bài', 'Hà Nội', []],
  ['SGN', 'Tân Sơn Nhất', 'TP. Hồ Chí Minh', ['Sài Gòn', 'Thành phố Hồ Chí Minh', 'TPHCM']],
  ['DAD', 'Đà Nẵng', 'Đà Nẵng', ['Hội An']],
  ['CXR', 'Cam Ranh', 'Nha Trang', ['Khánh Hòa']],
  ['PQC', 'Phú Quốc', 'Phú Quốc', ['Kiên Giang']],
  ['HPH', 'Cát Bi', 'Hải Phòng', ['Cát Bà']],
  ['HUI', 'Phú Bài', 'Huế', ['Thừa Thiên Huế']],
  ['VCA', 'Cần Thơ', 'Cần Thơ', []],
  ['DLI', 'Liên Khương', 'Đà Lạt', ['Lâm Đồng']],
  ['VII', 'Vinh', 'Vinh', ['Nghệ An']],
  ['VDO', 'Vân Đồn', 'Hạ Long', ['Quảng Ninh']],
  ['UIH', 'Phù Cát', 'Quy Nhơn', ['Bình Định']],
  ['THD', 'Thọ Xuân', 'Thanh Hóa', []],
  ['VDH', 'Đồng Hới', 'Đồng Hới', ['Quảng Bình']],
  ['BMV', 'Buôn Ma Thuột', 'Buôn Ma Thuột', ['Đắk Lắk']],
  ['PXU', 'Pleiku', 'Pleiku', ['Gia Lai']],
  ['TBB', 'Tuy Hòa', 'Tuy Hòa', ['Phú Yên']],
  ['VCL', 'Chu Lai', 'Tam Kỳ', ['Quảng Nam', 'Quảng Ngãi']],
  ['VCS', 'Côn Đảo', 'Côn Đảo', []],
  ['VKG', 'Rạch Giá', 'Rạch Giá', ['Kiên Giang']],
  ['CAH', 'Cà Mau', 'Cà Mau', []],
  ['DIN', 'Điện Biên', 'Điện Biên Phủ', []],
];

export const AIRPORTS: readonly Airport[] = VIETNAM.map(([code, name, city, aliases]) => ({
  code,
  name,
  city,
  aliases,
  timezone: 'Asia/Ho_Chi_Minh',
}));
const timezones = new Map(AIRPORTS.map((airport) => [airport.code, airport.timezone]));

/** undefined: not in the table. Callers must not guess a zone for it. */
export const airportTimezone = (code: string): string | undefined => timezones.get(code);
