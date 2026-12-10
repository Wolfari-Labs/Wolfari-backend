import type { OutfitReferenceImage } from './outfit-assets';

const KHMER_REFERENCE_URL =
  'https://scontent.fdad3-6.fna.fbcdn.net/v/t39.30808-6/839934724_1736168521632932_1602334766273307417_n.jpg?stp=dst-jpg_tt6&cstp=mx2048x1366&ctp=s2048x1366&_nc_cat=107&_nc_map=urlgen_bucketless&ccb=1-7&_nc_sid=f727a1&_nc_eui2=AeGPgAymihZu6T6eF0CzKISVz5t0REFl00DPm3REQWXTQM9m7U1zGi2c6FjZNfU_zUU11iND0PnQxDamhd-26Yth&_nc_ohc=vFyg0Pf09QwQ7kNvwF1ikFW&_nc_oc=AdpseJtyCra2ft3YbJD_VjrekV2XUtFeOUwuoj2PzjcFLJXJ14OU9r3j2oRJGm-4OH5e4X8WTsc6Qpe7HIWoNLlo&_nc_zt=23&_nc_ht=scontent.fdad3-6.fna&_nc_gid=yn3ERaeI2bU0j9yCnG6nkg&_nc_ss=7b3a8&oh=00_AQWO6jUIUmtR3ZxKRWKXhQGA7HtK0yEMeCgf5WqJeE8iyA&oe=6B1FDB33';

/** Researched external references and repaired source URLs, checked 2026-12-10.
 * These do not change the original editorial dataset or confer reuse rights.
 */
export const DRESSCODE_V13_IMAGE_SUPPLEMENTS: readonly (OutfitReferenceImage & {
  style_id: string;
})[] = [
  {
    style_id: 'ao_dai',
    url: 'https://www.lavender.com.vn/wp-content/uploads/tao-dang-chup-anh-ao-dai-nhom-dep-cung-ban-be-trend-2025-1024x683.jpg',
    source_url:
      'https://www.lavender.com.vn/wp-content/uploads/tao-dang-chup-anh-ao-dai-nhom-dep-cung-ban-be-trend-2025-1024x683.jpg',
    attribution: 'Lavender',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'source_supplied_pending_review',
    license_url: null,
    review_notes: 'Ảnh tham khảo cho Áo dài do người dùng cung cấp.',
  },
  {
    style_id: 'trang_phuc_dao_do',
    url: 'https://maichauhideaway.com/Data/Sites/1/media/tin-tuc/%E1%BA%A3nh-b%C3%A0i-vi%E1%BA%BFt/t5-2025/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao-(2).png',
    source_url:
      'https://maichauhideaway.com/Data/Sites/1/media/tin-tuc/%E1%BA%A3nh-b%C3%A0i-vi%E1%BA%BFt/t5-2025/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao/trang-ph%E1%BB%A5c-ng%C6%B0%E1%BB%9Di-dao-(2).png',
    attribution: 'Mai Châu Hideaway',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'source_supplied_pending_review',
    license_url: null,
    review_notes: 'Ảnh tham khảo cho trang phục Dao đỏ do người dùng cung cấp.',
  },
  {
    style_id: 'trang_phuc_khmer_nam_bo',
    url: KHMER_REFERENCE_URL,
    source_url: KHMER_REFERENCE_URL,
    attribution: 'Ảnh do người dùng cung cấp qua Facebook',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'source_supplied_pending_review',
    license_url: null,
    review_notes: 'Ảnh tham khảo cho trang phục Khmer do người dùng cung cấp.',
  },
  {
    style_id: 'casual_nang_dong',
    url: 'https://media.routine.vn/400x0/prod/media/phong-cach-casual-png-er3s.webp',
    source_url: 'https://media.routine.vn/400x0/prod/media/phong-cach-casual-png-er3s.webp',
    attribution: 'Routine',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'source_supplied_pending_review',
    license_url: null,
    review_notes: 'Ảnh tham khảo cho Casual dạo phố do người dùng cung cấp.',
  },
  {
    style_id: 'polo_casual',
    url: 'https://mcdn.coolmate.me/uploads/May2025/ao-polo-nam-mac-hang-ngay.jpg?aio=w-713',
    source_url: 'https://www.coolmate.me/collection/ao-polo-nam',
    attribution: 'Coolmate',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc áo polo và jeans, chụp khi ngồi. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'so_mi_du_lich',
    url: 'https://n7media.coolmate.me/image/April2025/ao-so-mi-qua-quan-jean-nam_25.jpg',
    source_url: 'https://www.coolmate.me/blog/mac-ao-so-mi-nam-dep',
    attribution: 'Coolmate',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép hai mẫu nam mặc sơ mi đóng cúc với jeans. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'casual_khoac_ngoai',
    url: 'https://n7media.coolmate.me/image/September2024/top-06-kieu-phoi-ao-so-mi-khoac-ngoai-nam-cuc-chat_493.jpg',
    source_url: 'https://www.coolmate.me/blog/top-06-kieu-phoi-ao-so-mi-khoac-ngoai-nam-cuc-chat',
    attribution: 'Coolmate',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép mẫu mặc sơ mi mở cúc khoác ngoài áo thun và ảnh sản phẩm. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'set_dong_bo_dao_pho',
    url: 'https://www.thefashionisto.com/wp-content/uploads/2024/06/GANT-Summer-2024-005.jpg',
    source_url: 'https://www.thefashionisto.com/gant-summer-2024-inspires-with-sunlit-style/',
    attribution: 'The Fashionisto / GANT Summer 2024',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc sơ mi và quần short đồng bộ họa tiết. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'college_casual',
    url: 'https://canifa.com/blog/wp-content/uploads/2026/04/phoi-varsity-jacket-cung-quan-jean-va-sneaker-trang.jpg',
    source_url: 'https://canifa.com/blog/varsity-jacket',
    attribution: 'CANIFA',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép hai mẫu nam mặc varsity jacket, jeans và sneaker. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'korean_casual',
    url: 'https://cdn.hstatic.net/1000360022/file/e-han-quoc-nam-don-gian-nhung-tinh-te_5476395eec7040469e734e79d42b6226.jpg',
    source_url: 'https://icondenim.com/blogs/thoi-trang/cach-phoi-do-nam-phong-cach-han-quoc',
    attribution: 'ICONDENIM',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép các bộ phối cardigan hoặc áo khoác mỏng, áo thun và quần suông. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'clean_fit',
    url: 'https://cdn.hstatic.net/1000360022/file/va-ty-le-chuan-cho-style-nam-han-quoc_a3ff05fdc79a44f6b794dad253fecdee.jpg',
    source_url: 'https://icondenim.com/blogs/thoi-trang/cach-phoi-do-nam-phong-cach-han-quoc',
    attribution: 'ICONDENIM',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép các bộ phối ít chi tiết, quần ống đứng và giày đơn giản. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'denim_on_denim',
    url: 'https://assets.vogue.com/photos/686e91589a376ba9091ff024/master/w_1600%2Cc_limit/Paris%2520Couture%2520_FW25_STREETSTYLE_Philoh_06.jpg',
    source_url: 'https://www.vogue.com/article/denim-on-denim',
    attribution: 'Vogue / Phil Oh',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh đường phố có áo khoác denim và quần denim trên cùng bộ phối. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'city_boy_casual',
    url: 'https://cdn.shopify.com/s/files/1/0250/2397/1437/files/blog_city_boy-02.jpg?v=1783932944',
    source_url: 'https://ka-pok.com/en-au/blogs/blog/city-boy-edit-3-daily-wear-inspirations',
    attribution: 'kapok',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh sắp các món đồ phối cùng nhau, gồm sơ mi rộng, quần dài, mũ và túi; không có người mẫu. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'skater_casual',
    url: 'https://assets.vans.com/image/upload/c_limit,w_1080/q_auto:best,f_auto:image,d_na.png/v1764716635/card-7-2-riser-pads-blue',
    source_url: 'https://www.vans.com/en-us/news/2-riser-pads-skate-old-skool-blue',
    attribution: 'Vans',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh người trượt ván mặc áo rộng, quần baggy và giày skate. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'tropical_casual',
    url: 'https://nobifashion.vn/clients/assets/img/posts/outfit-don-gian-cho-anh-em-chua-biet-quan-hop-voi-so-mi-hawaii-la-gi-4.webp',
    source_url:
      'https://nobifashion.vn/blog/giai-ma-so-mi-hawaii-cach-chon-va-phoi-do-chuan-mua-he-that-chat',
    attribution: 'Nobi Fashion',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép hai mẫu mặc sơ mi họa tiết nhiệt đới và short trơn. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'nautical_casual',
    url: 'https://us.saint-james.com/cdn/shop/files/9858_FA-MARINE-NEIGE-E-shop-BD-03.jpg?crop=center&height=2000&v=1789118715&width=1400',
    source_url:
      'https://us.saint-james.com/products/minquiers-modern-authentic-breton-stripe-shirt-soft-cotton-men-fit-navy-white',
    attribution: 'Saint James',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc áo sọc Breton, jeans và giày đơn giản. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'safari_casual',
    url: 'https://www.thefashionisto.com/wp-content/uploads/2020/03/Mango-Man-2020-Winning-Formula-009.jpg',
    source_url: 'https://www.thefashionisto.com/mango-2020-winning-formula/',
    attribution: 'Mango / The Fashionisto',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc áo khoác safari có túi hộp và quần dài. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'rugby_casual',
    url: 'https://nzanewzealand.com/media/catalog/product/3/9/39bca111029906232d9290a7f48a00150156f594_image.jpg',
    source_url:
      'https://nzanewzealand.com/striped-black-and-white-rugby-shirt-powder-sand-24gn210-powder-sand',
    attribution: 'NZA New Zealand Auckland',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc áo rugby có cổ, sọc ngang bản rộng và jeans. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'retro_tracksuit_90s',
    url: 'https://cdn.elleman.vn/i_VHPZuMJSG2d7KzFrpnANEbklLtwP_mU9DDtNDL3Uo/rs:fit:1280:0/quality:82/2020/09/11/183890/4.1_binz_binz-m%E1%BA%B7c-tracksuit-mau-do_elle-man_0920.jpg@webp',
    source_url: 'https://www.elleman.vn/elle-man-360/nhan-vat/phong-cach-thoi-trang-binz/',
    attribution: 'ELLE Man Viet Nam',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh toàn thân mặc track jacket và track pants đồng bộ cảm hứng retro. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'motorsport_casual',
    url: 'https://tokyofashion.com/wp-content/uploads/2020/01/TK-2019-11-09-010-001-Harajuku-600x900.jpg',
    source_url:
      'https://tokyofashion.com/japanese-musician-harajuku-f1-racing-jacket-san-to-nibun-no-ichi-style/',
    attribution: 'Tokyo Fashion',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh đường phố cá nhân mặc áo khoác racing, quần dài và sneaker. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'normcore',
    url: 'https://www.uniqlo.com/vn/vi/news/topics/2025123002/img/165T_251230V3Zzcf.png',
    source_url: 'https://www.uniqlo.com/vn/vi/news/topics/2025123002/',
    attribution: 'UNIQLO Việt Nam',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân minh họa trang phục đơn giản và ít chi tiết. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'techwear_urban',
    url: 'https://cdn.hstatic.net/1000284478/file/techwear-1_d8ee3deb8d17495c9214628b7d2f93bb_grande.jpg',
    source_url: 'https://www.maisononline.vn/blogs/news/techwear-la-gi',
    attribution: 'MaisonOnline',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc áo khoác kỹ thuật và quần cargo với chi tiết túi, dây. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'dark_academia',
    url: 'https://bazaarvietnam.vn/wp-content/uploads/2023/09/harper-bazaar-phong-cach-dark-academia-la-gi-5.jpg',
    source_url: 'https://bazaarvietnam.vn/phong-cach-dark-academia-la-gi/',
    attribution: 'Harper’s Bazaar Việt Nam',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân phối sơ mi cổ trắng, gile tối, chân váy xếp ly dài, mũ và boots. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'light_academia',
    url: 'https://www.uniqlo.com/vn/vi/news/topics/2025123002/img/165T_251230rywAf6.png',
    source_url: 'https://www.uniqlo.com/vn/vi/news/topics/2025123002/',
    attribution: 'UNIQLO Việt Nam',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân ngồi ngoài trời, phối áo len sáng, chân váy dài và giày cổ điển. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'grunge_90s',
    url: 'https://cdn.hstatic.net/1000284478/file/grunge-style-7_d1bac1d9c1e04a1bb1fed132e69bf229_grande.jpg',
    source_url: 'https://www.maisononline.vn/blogs/news/phong-cach-grunge',
    attribution: 'MaisonOnline',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép hai bộ phối đường phố với áo caro khoác ngoài, denim và boots. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'soft_girl',
    url: 'https://file.hstatic.net/1000284478/file/soft-_girl-la-gi-8_959257e876274f6089acdbc57bdb349d.png',
    source_url: 'https://www.maisononline.vn/blogs/kien-thuc-thoi-trang/soft-girl-la-gi',
    attribution: 'MaisonOnline',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc cardigan hồng nhạt và váy hoa mềm. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'soft_boy',
    url: 'https://cdn.hstatic.net/1000284478/file/soft-boy-18_8273064ea6114cd79c6ca69269b57101_grande.jpg',
    source_url: 'https://www.maisononline.vn/blogs/news/soft-boy-la-gi',
    attribution: 'MaisonOnline',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân mặc cardigan, áo thun và quần vải; khung hình đến đùi, không thấy giày. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'acubi_korean',
    url: 'https://file.hstatic.net/1000284478/file/acubi-style-1_7864341ad32d42f58023abf89e9e4fad.jpg',
    source_url:
      'https://www.maisononline.vn/blogs/xu-huong-thoi-trang/acubi-style-la-gi-phoi-do-phong-cach-acubi',
    attribution: 'MaisonOnline',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân từ cổ xuống, phối áo ôm, lớp mỏng và quần cargo. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'blokette',
    url: 'https://bazaarvietnam.vn/wp-content/uploads/2024/04/items-dinh-hinh-phong-cach-blokette-2.jpg',
    source_url: 'https://backend.bazaarvietnam.vn/vocabulary/blokette-la-phong-cach-thoi-trang-gi/',
    attribution: 'Harper’s Bazaar Việt Nam',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân phối áo jersey thể thao với chân váy caro. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'kidcore',
    url: 'https://hips.hearstapps.com/hmg-prod/images/lead-image-kids-hannah-01-1670281836.jpg?crop=0.502xw:1.00xh;0.253xw,0&resize=640:*',
    source_url: 'https://www.seventeen.com/fashion/g42150956/kidcore-aesthetic-outfits-style/',
    attribution: 'Seventeen / Hearst',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh ghép biên tập có áo sọc cầu vồng, yếm denim và phụ kiện vui nhộn. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'j_streetwear',
    url: 'https://tokyofashion.com/wp-content/uploads/2019/06/NK-2019-04-28-004-001-Harajuku-DZ7-9130-600x900.jpg',
    source_url:
      'https://tokyofashion.com/cote-mer-streetwear-in-harajuku-w-face-mask-aqua-hair-red-hair-broke-city-gold-denim-jacket-hoodie-sweaters-cargo-pants-asics-sneakers/',
    attribution: 'Tokyo Fashion',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh hai người tại Harajuku, phối graphic, nhiều lớp, cargo và sneaker. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'smart_casual_du_lich',
    url: 'https://www.elleman.vn/wp-content/uploads/2022/08/21/216850/@carlos_domord-smartcasual-elleman.jpg',
    source_url: 'https://www.maisononline.vn/blogs/news/phong-cach-smart-casual',
    attribution: 'MaisonOnline / ELLE Man / @carlos_domord',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh cá nhân ngoài phố phối sơ mi mở cổ, quần vải và loafer. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'hiphop_2000s',
    url: 'https://funktasy.com/wp-content/uploads/2025/07/HiddenRsch-JulezSa-1.jpg',
    source_url: 'https://funktasy.com/fashion/evolution-of-hip-hop-fashion-2000s/',
    attribution: 'Funktasy Magazine',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Ảnh nhóm nam trong bài biên tập về hip-hop 2000s; không thấy đầy đủ chân và giày. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'ao_tac_tay_thung',
    url: 'https://cdn2.tuoitre.vn/tcdulichtphcm/media/upload/3-2023/images/2023-08-04/362649110_3469966133267354_13188-1691107356-264-width1554height1063.jpg',
    source_url: 'https://tuoitre.vn/dulichtphcm/news-10757798.htm',
    attribution: 'Tuổi Trẻ · Tạp chí Du lịch TP.HCM',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Giữ cùng ảnh gốc, sửa URL sang CDN mới của Tuổi Trẻ; ảnh nhóm mặc áo tấc tay thụng. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'streetwear_phom_rong',
    url: 'https://voguecultures.co.uk/wp-content/uploads/2026/10/streetwear-clothing.png',
    source_url:
      'https://voguecultures.co.uk/wp-content/uploads/2026/10/streetwear-clothing.png',
    attribution: 'Vogue Cultures',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'source_supplied_pending_review',
    license_url: null,
    review_notes: 'Ảnh tham khảo cho Streetwear do người dùng cung cấp.',
  },
  {
    style_id: 'boho_doi_cat',
    url: 'https://cdn.elle.vn/kg7TFucR_q8owGdq-FjObiXeqk5CDxmlHD2EUdekV-U/rs:fit:1280:0/sharpen:0.5/quality:82/2026/05/29/762788/mini-dress-dien-theo-phong-cach-boho.jpg@webp',
    source_url: 'https://www.elle.vn/fashion/goi-y-dong-phuc-mua-he-hoi-ban-than-sanh-dieu-2026/',
    attribution: 'ELLE Vietnam · @siromoonn',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Thay URL trả 404 bằng ảnh nhóm nữ phối váy ngắn boho, khăn bandana và boots; không chụp tại đồi cát. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'gorpcore_do_thi',
    url: 'https://cdn.shopify.com/s/files/1/0932/5569/6681/files/1O4A0252_copy_9f351540-639b-4746-9f8d-0012be63d76b.jpg?v=1770261846',
    source_url: 'https://yame.vn/blogs/gu-an-mac/gorpcore-meo-mac-do-outdoor-ben-vung-thoi-trang',
    attribution: 'YaMe',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'REFERENCE_CHECKED',
    license_url: null,
    review_notes:
      'Thay URL mất kết nối bằng ảnh cá nhân mặc áo khoác kỹ thuật, ba lô và mũ bucket trong bài Gorpcore của YaMe. Minh họa cách phối đồ; không đại diện mọi thành viên của nhóm. Ảnh tham khảo bên ngoài, chưa xác lập quyền tái sử dụng thương mại.',
  },
  {
    style_id: 'ao_ngu_than',
    url: 'https://namtuyen.com/upload/baiviet/aodainamaodainguthantruyenthongnamtuyentphcm2-2-1329.jpg',
    source_url:
      'https://namtuyen.com/upload/baiviet/aodainamaodainguthantruyenthongnamtuyentphcm2-2-1329.jpg',
    attribution: 'Áo dài Nam Tuyên',
    usage_status: 'REFERENCE_ONLY',
    review_status: 'USER_SELECTED_REFERENCE',
    license_url: null,
    review_notes:
      'Ảnh thay thế do người dùng chọn cho Áo ngũ thân tay chẽn; hai người mặc áo ngũ thân tay chẽn. Ảnh tham khảo từ Nam Tuyên.',
  },
];
