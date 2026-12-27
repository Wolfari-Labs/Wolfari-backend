# Tìm và duyệt địa điểm

Áp dụng cho `GET /api/v1/trips/{tripId}/places/search`, `…/places/{placeId}`, `…/places/highlights` và `GET /api/v1/travel/places`. Mã ở `apps/travel-intelligence-service/src/poi-query.ts` (đọc câu, so tên), `poi-catalog.ts` (SQL, xếp hạng, gộp, phân trang) và `places.service.ts`. Hợp đồng ở `docs/api/places.openapi.json`.

## Phạm vi

Server không tự đặt vị trí. `meta.search_area` nói phạm vi đã dùng.

| Yêu cầu | Phạm vi | `search_area` |
| --- | --- | --- |
| Có tên, có tọa độ | 50 km quanh điểm. Nới toàn quốc nếu ở đó chưa có ít nhất ba tên khớp mà đứng đầu là chính địa điểm (một nơi lưu trú hay quán mượn tên không tính) | `AROUND`, `widened` |
| Có tên, không tọa độ, khung hay `scope` | Toàn quốc | `NATIONWIDE` |
| Không tên, có tọa độ | Trong `radius_m` | `AROUND` |
| Có khung (`bbox`) | Trong khung | `FRAME` |
| Không tên, tọa độ hay khung | 400, `details.reason = SEARCH_AREA_REQUIRED` | |

Khung duyệt tối đa 2° mỗi chiều, quá thì trả 400 `BBOX_TOO_LARGE`. Tìm tên với `scope=viewport` nhận khung rộng bất kỳ. Geoapify chỉ được gọi khi có tọa độ, ở trang đầu và khi danh mục trả quá ít.

Không truyền `category` thì tìm trong nhóm tham quan, cộng các điểm tham quan có hồ sơ mà danh mục xếp vào nhóm khác (Bưu điện Sài Gòn, Chợ Đông Ba). Với một tên từ ba chữ cái, server tìm thêm nhà hàng, cà phê, lưu trú khi câu nói rõ loại đó ("Cộng cà phê") hoặc khi chưa thấy chính nơi được gọi tên ("Bánh mì Phượng"). Có `category`, kể cả `tourism`, thì giữ đúng nhóm đó.

## Đọc câu tìm

1. Bỏ dấu, chữ hoa, gạch nối, dấu câu và khoảng trắng thừa. Nếu cả câu lẫn tên đều có dấu mà khác nhau ("chợ đêm", "Chợ Đệm") thì đó là hai từ khác nhau.
2. Địa giới ở cuối câu thành bộ lọc vùng: tỉnh hiện hành, tỉnh cũ, thành phố, viết tắt, "Quận 1", và quận/huyện/phường/xã gõ có dấu. Tên thật chứa địa danh ("Bảo tàng Đà Nẵng") vẫn được so nguyên cụm trước. Danh sách ở `VN_PROVINCE_ALIASES`.
3. Từ chỉ loại ("hồ", "chợ", "sân bay") cho biết loại mong muốn, theo `POI_TYPE_WORDS`. Không có ngoại lệ theo từng địa danh.
4. Tên khác của cùng một nơi lấy từ `poi_entities.search_text` và `aliases` của bản tuyển chọn đang bật.

## Xếp hạng tên

Các nhóm, từ trên xuống:

1. Chính địa điểm: đúng tên và loại phù hợp, hoặc điểm golden hay điểm có hồ sơ `priority` từ 4 mà tên chứa cả câu.
2. Đúng tên nhưng khác loại, hoặc nơi phù hợp mà tên chủ yếu là câu tìm. Nơi có hồ sơ đứng trước.
3. Nơi phù hợp chỉ nhắc tên.
4. Cơ sở khác nhắc tên.
5. Từ cuối còn gõ dở.
6. Chỉ địa chỉ khớp.
7. Chính tả gần giống. Chỉ dùng khi chưa có gì và không có `scope`.

"Loại phù hợp" là loại nêu trong câu, sau đó là điểm tham quan và đầu mối giao thông. Tên riêng thuộc phần lớn một loại cơ sở được coi là chuỗi ("Highlands"). Trong một nhóm: mức khớp tên, loại, quyết định tuyển chọn, golden, `priority` của hồ sơ, đúng quận, vị trí của cụm trong tên, khoảng cách, độ tin cậy, mã.

Khi không có kết quả, `meta.suggestions` nêu nhóm khác (`OTHER_GROUP`), tỉnh khác (`OTHER_AREA`) hoặc tên gần giống (`SIMILAR_NAME`). Server không tự đổi phạm vi.

## Duyệt và lớp tuyển chọn

Thứ tự: REVIEW ở cuối, rồi tier, ELIGIBLE trước điểm chưa có quyết định, thành phần sau địa điểm cha, độ tin cậy (hoặc khoảng cách khi duyệt quanh điểm). `EXCLUDED` và `ACCESS_POINT` không hiện khi duyệt nhưng vẫn tìm được bằng tên. Riêng nơi thờ tự `EXCLUDED` chỉ trả lời khi câu tìm có từ chỉ nơi thờ tự, trùng đúng tên, hoặc có dưới 3 kết quả khác. Bản ghi `SAME` gộp thành một thẻ trước khi giới hạn, kèm `entity_id` và `merged_count`. Thẻ của mã chính dùng tên đã duyệt của thực thể ("Hồ Tây" thay "West Lake"), cả trong `selection_token`; thẻ thiếu ảnh dùng ảnh tốt nhất của bản ghi cùng thực thể.

Khi duyệt khung, trong mười thẻ liền nhau có tối đa ba thẻ cùng loại nếu khung còn loại khác. Quy tắc này chỉ đổi chỗ các thẻ ngang hạng và giữ nguyên thứ tự golden. Đo trước khi có bản tuyển chọn, trên 240 ô lưới bốn cỡ: số loại trong mười thẻ đầu tăng từ 4,1–4,6 lên 5,5–5,6. Không dùng khoảng cách tới tâm khung: thử nghiệm chỉ kéo thẻ gần tâm hơn 5–18%, không tăng số loại và giảm nhẹ độ tin cậy.

Không có bản tuyển chọn, hoặc đọc nó lỗi, thì kết quả giữ cách xếp không tuyển chọn.

## Điểm nổi bật của một tỉnh

`GET …/places/highlights?province_code=48&limit=12` trả thẻ như tìm kiếm, thêm `area`, `priority`, `tip`; `typical_duration_min` là thời gian ghé trong hồ sơ. Nguồn là [hồ sơ địa điểm](poi-curation.md#hồ-sơ-địa-điểm) của release đang bật, nên tỉnh chưa có hồ sơ trả danh sách rỗng.

- Xếp theo `priority`. Trong các nơi ngang nhau, nơi kế tiếp là nơi có loại và khu ít xuất hiện nhất. Mã trùng và `priority` 1 không xuất hiện.
- Mặc định xét mọi nơi có hồ sơ, với tối đa hai chỗ ăn uống. Có `category` thì chỉ lấy nhóm đó.
- `exclude` bỏ điểm đã lưu cùng cả thực thể của nó. `from` và `to` (phải có cả hai) bỏ nơi trái mùa trong mọi tháng của chuyến.
- Mã ở `poi-catalog-highlights.ts`.

## Điểm đã lưu và trang tiếp

- `exclude`: tối đa 100 mã đã lưu. Cả thực thể của mã đó bị loại trước khi giới hạn.
- `cursor`: lấy từ `meta.next_cursor`, giữ nguyên các tham số khác. Con trỏ đếm vị trí trong danh sách đầy đủ nên lưu thêm điểm giữa hai trang không làm lặp hay sót. Danh sách đổi thì trả 400 `PLACES_CURSOR_STALE`; client tải lại trang đầu.
- Xem tiếp được trong 200 tên tốt nhất mỗi truy vấn hoặc 500 bản ghi của khung.
- `GET …/places/{placeId}` trả thông tin mới và `selection_token` mới, sau khi kiểm tra tư cách thành viên như tìm kiếm.

## Kết quả trước và sau

Đo ngày 23/12/2026 trên DB phát triển (1,2 triệu POI, release `cur-9a427a15-1d525d2be819`), trung vị ba lượt sau lượt đầu, gọi thẳng lớp danh mục, không gồm gRPC, ảnh và mạng. "Trước" là mã cũ, vốn không đọc bản tuyển chọn. Cột cuối là mili giây.

| Câu | Phạm vi | Ba hạng đầu trước | Ba hạng đầu sau | Thời gian |
| --- | --- | --- | --- | --- |
| (duyệt) | khung Hà Nội | Manzi (gallery); Savage (performance_venue); Kinergie Studio (gallery) | Manzi (gallery); Vietnam Military History Museum (museum); Hanoi Opera House (performance_venue) | 19 → 48 |
| (duyệt) | khung TP.HCM | Goethe-Institut Ho-Chi-Minh-Stadt (attraction); Galerie Quynh Contemporary Art (gallery); Museum of Traditional Vietnamese Medicine (museum) | Museum of Traditional Vietnamese Medicine (museum); Saigon Opera House (performance_venue); Dam Sen Water Park (water_park) | 22 → 51 |
| (duyệt) | khung Đà Nẵng | Sun World Bà Nà Hills (theme_park); Bán đảo Sơn Trà (nature_area); Bảo tàng Điêu khắc Chăm Đà Nẵng (museum) | Sun World Bà Nà Hills (theme_park); Bán đảo Sơn Trà (nature_area); Bảo tàng Điêu khắc Chăm Đà Nẵng (museum) | 8 → 30 |
| Hồ Gươm | khung Hà Nội | Hồ Gươm (nature_area); Hồ Gươm Mobile - 85 Thợ Nhuộm (nature_area); Hồ Gươm - Hà Nội (nature_area) | Hồ Hoàn Kiếm (historic); Hồ Gươm,Hà Nội (nature_area); Hàm Cá mập Hồ Gươm (nature_area) | 15 → 31 |
| Hồ Gươm Hà Nội | khung Hà Nội | không có | Hồ Hoàn Kiếm (historic); Hồ Gươm,Hà Nội (nature_area); Hàm Cá mập Hồ Gươm (nature_area) | 37 → 32 |
| Hồ Hoàn Kiếm | khung Hà Nội | Hồ Hoàn Kiếm (historic); Ho Hoan Kiem (nature_area); Phố Đi Bộ - Hồ Hoàn Kiếm Hà Nội (historic) | Hồ Hoàn Kiếm (historic); Đài phun nước Hồ Hoàn Kiếm (nature_area); Phố đi bộ Hồ Gươm (trailhead) | 52 → 76 |
| Văn Miếu | khung Hà Nội | Văn Miếu Quốc Tử Giám (historic); Văn miếu quốc tử giám (temple); Phố Văn Miếu Quận Đống Đa Hà Nội (historic) | Văn Miếu Quốc Tử Giám (historic); Hồ Văn - Văn Miếu (historic); Phố Văn Miếu Quận Đống Đa Hà Nội (historic) | 25 → 38 |
| Hồ Tây | khung Hà Nội | Hồ Tây (nature_area); Hồ Tây (park); Hồ Tây, Hồ Trúc Bạch (historic) | West Lake (nature_area); Hồ Tây Nộng Dó (nature_area); HỒ TÂY LỘNg GiÓ (nature_area) | 30 → 187 |
| Chợ Bến Thành Quận 1 | khung TP.HCM | không có | Chợ Bến Thành - Quận 1 - TPHCM (attraction); Chợ Bến Thành - Chobenthanh.com.vn (market); Cửa Tây Chợ Bến Thành (market) | 69 → 49 |
| Nhà thờ Đức Bà | khung TP.HCM | Nhà thờ Đức Bà (temple); Nhà thờ đức bà (temple); Nhà Thờ Đức Bà - Sài Gòn (temple) | Saigon Notre Dame Basilica (temple); Nhà Thờ Đức Bà - Sài Gòn (temple); Nhà thờ Đức Bà Sài Gòn (temple) | 56 → 50 |
| Cầu Rồng Đà Nẵng | khung Đà Nẵng | Cầu Rồng Đà Nẵng (bridge) | Cầu Rồng (bridge); Cầu Rồng Sông Hàn TP Đà Nẵng (performance_venue); Công viên Cầu Rồng (performance_venue) | 7 → 68 |
| Mỹ Khê | khung Đà Nẵng | Bãi biển Mỹ Khê (beach); My Khe Beach (beach); My Khe Beach (beach) | Bãi biển Mỹ Khê (beach); Bãi tắm Mỹ Khê (beach); My Khe Beach (beach) | 7 → 62 |
| Hồ Gươm | toàn quốc | Hồ Gươm (cafe); Hồ Gươm (nature_area); Hồ Gươm (nature_area) | Hồ Hoàn Kiếm (historic); Hồ Gươm (nature_area); Hồ Gươm (nature_area) | 22 → 104 |
| Văn Miếu | toàn quốc | Van Mieu (traveler_service); Văn Miếu Quốc Tử Giám (historic); Van Mieu 2 Hotel (accommodation) | Văn Miếu Quốc Tử Giám (historic); Văn Miếu Huế (historic); VĂN MiẾU BẮC Ninh (historic) | 34 → 135 |
| Chợ Bến Thành Quận 1 | toàn quốc | không có | Chợ Bến Thành (shopping); Cho Ben Thanh (shopping); Chợ Bến Thành - Quận 1 - TPHCM (attraction) | 76 → 102 |
| Sân bay Đà Nẵng | toàn quốc | Nhà hàng Lucky cafe Sân bay Đà Nẵng (cafe); Cho thuê xe máy tại sân bay Đà Nẵng. (restaurant); Xe 4-45 chỗ chuyên đón tiễn sân bay Đà Nẵng (wellness) | Sân bay quốc tế Đà Nẵng (transport_hub); Sân Bay Quốc Tế Đà Nẵng (transport_hub); Sân bay quốc tế Đà Nẵng (transport_hub) | 51 → 78 |
| Hồ Tây | không vị trí | Bánh Tôm Hồ Tây Phượng Hiền - Đà Nẵng (restaurant); Bánh Tôm Hồ Tây Phượng Hiền - Đà Nẵng (restaurant); Bánh Tôm Hồ Tây -214 Đỗ Bá- Đà Nẵng (restaurant) | West Lake (nature_area); Hồ Tây-Di Linh Lâm Đồng (nature_area); Hồ Tây Nộng Dó (nature_area) | 49 → 389 |
| Sân bay Đà Nẵng | không vị trí | Star Cafe (cafe); Burger King (restaurant); Ga quốc nội Sân bay Đà Nẵng (transport_hub) | Sân bay quốc tế Đà Nẵng (transport_hub); Sân Bay Quốc Tế Đà Nẵng (transport_hub); Sân bay quốc tế Đà Nẵng (transport_hub) | 52 → 89 |
| Mỹ Khê | không vị trí | Bãi biển Mỹ Khê (beach); MAY Da Nang Decor (traveler_service); Zalo Sea Hotel (accommodation) | Bãi biển Mỹ Khê (beach); Bien My khe, Quang ngai (beach); Bãi tắm Mỹ Khê (beach) | 29 → 246 |
| Highlands | không vị trí | Highlands Coffee Kiosk Airport (cafe); Highlands Coffee (cafe); Highlands Coffee (cafe) | Highlands (cafe); Highlands Coffee (cafe); Highlands Coffee (cafe) | 21 → 40 |
| Hồ Gươmm | quanh Hà Nội | Trà đá Hồ Gươm (cafe); CLB YOGA CƯỜI Hồ Gươm - Laughter CLUB (sports_recreation); CLB YOGA CƯỜI Hồ Gươm - Laughter CLUB (sports_recreation) | Hồ Hoàn Kiếm (historic); Hàm Cá mập Hồ Gươm (nature_area); Hồ Gươm-Hà Nội (nature_area) | 72 → 127 |
| Hồ Gươm | quanh Hà Nội | Hồ Gươm (cafe); Hồ Gươm (nature_area); Hồ Gươm (nature_area) | Hồ Hoàn Kiếm (historic); Hồ Gươm (nature_area); Hồ Gươm (nature_area) | 22 → 54 |

Trên 22 dòng này p95 là 246 ms (trước: 72 ms), cao nhất 389 ms. Bộ mở rộng 91 truy vấn, gồm cả câu một, hai chữ cái như "ca", "ph", có p95 689 ms (trước: 450 ms) và cao nhất 732 ms (trước: 1.385 ms). Máy đo đang chạy việc khác nên số dao động giữa các lượt. Bản mới chậm hơn ở câu thường vì đọc nhiều ứng viên hơn rồi mới xếp hạng.

`EXPLAIN (ANALYZE, BUFFERS)` cho thấy tìm tên dùng `ix_pois_snapshot_text`, khung rộng kết hợp `ix_pois_search` với `ix_pois_snapshot_category_geo`, duyệt khung dùng `ix_pois_snapshot_category_geo`. Chỉ câu hai chữ cái quét tuần tự, khoảng 520 ms. Vì vậy không thêm index hay migration.
