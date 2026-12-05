# Wolfari Backend · Dữ liệu và hiện trạng FR-DS02, FR-DS04

**Mốc kiểm tra:** 05/12/2026, nhánh `main`, commit `a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f`. Yêu cầu nghiệp vụ lấy từ SRS v2.3 §5.4, hợp đồng đích lấy từ DDL/API/Event v1.1. Số lượng POI bên dưới có ghi rõ nguồn Git, file local, bản sao lưu hoặc báo cáo. [SRS chính thức](docs/Wolfari_SRS_v2.3_ChinhThuc.docx) · [Đặc tả API](docs/Wolfari_DDL_API_Event_Specification_v1.1_ChinhThuc.docx) · [ERD chính thức](docs/Wolfari_ERD_Database_v1.2_ChinhThuc.docx).

## 1. Kết luận cho hai chức năng core

| Câu hỏi | Kết quả tại mốc kiểm tra |
| --- | --- |
| Đang có dataset gì? | Git chứa **49 POI golden Đà Nẵng và vùng phụ cận**. Máy có **2.288.379** dòng Overture thô theo vùng bao. Bản sao lưu của lần xử lý toàn quốc chứa **1.218.583 POI Overture sau lọc/gộp**. Cộng 49 golden thành **1.218.632 POI** trong snapshot được báo cáo ngày 18/11. Đây là các giai đoạn của cùng pipeline, không cộng dồn số thô với số sau lọc. |
| Dataset chuẩn tới mức nào? | Đủ cơ sở để chọn địa điểm theo khóa, tên, loại và tọa độ. Golden hiệu lực có **49/49** tọa độ mang cờ đã duyệt và **49/49** thời lượng ghé điển hình, nhưng **0/49** có giờ mở cửa. Tầng Overture sau lọc có khóa, tỉnh, nguồn và giấy phép, nhưng pipeline hiện tại không cấp giờ mở cửa hoặc thời lượng ghé cho tầng này. |
| Đã làm sạch trùng chưa? | **Đã làm sạch theo quy tắc, có kết quả đo.** Có 32 bản ghi Overture ghép vào 21 golden, 2.111 bản ghi Overture trùng nội bộ được gộp. Kiểm lại bản sau lọc cho **0 cặp Overture cùng tên đã chuẩn hóa, cùng nhóm, cách nhau ≤30 m** theo phép đo mô tả ở mục 3. Vẫn có tọa độ dùng chung, ghim dồn và trường hợp ghép tên yếu cần người duyệt. |
| FR-DS02 · Đề xuất thứ tự ghé thăm | **Có nền, thiếu chức năng đầu cuối.** Có địa điểm đã chọn, timeline, OSRM, preview và receipt. Còn thiếu dữ liệu giờ mở cửa đáng tin cậy, đường truyền thuộc tính vào DSS, thuật toán xếp có ràng buộc, kết quả chưa xếp và Apply thứ tự an toàn. |
| FR-DS04 · Cảnh báo xung đột lịch | **Có thể làm ngay trên Plan hiện có.** Có cặp giờ hoạt động, múi giờ Trip và dịch vụ lấy thời gian đi đường. Còn thiếu bộ luật overlap/thiếu phút, danh sách chặng chưa kiểm tra và endpoint advisory theo SRS. Không cần đợi bổ sung giờ mở cửa mới làm phần này. |

**Trạng thái vận hành:** đã đọc trực tiếp CSV, Parquet và các báo cáo trong ZIP. Docker Engine local không kết nối được tại thời điểm kiểm tra. Vì vậy chưa xác định snapshot active của `travel_db`, số Trip/activity thực tế hoặc tình trạng OSRM đang phục vụ. Một máy clone Git chỉ nhận dữ liệu nhỏ dưới `data/poi/`. [Quy trình snapshot và lưu trữ](docs/architecture/poi-overture.md).

## 2. Dữ liệu hiện có và vai trò của từng lớp

| Lớp dữ liệu | Vị trí | Bằng chứng và cách sử dụng |
| --- | --- | --- |
| Golden có quản lý phiên bản | [CSV gốc](data/poi/danang_golden.csv), [override đã duyệt](data/poi/danang_golden.overrides.csv) | 49 điểm, 16 loại, tier 1/2/3 lần lượt 18/21/10. Có tên Việt/Anh, loại hoạt động, trong/ngoài trời, thời lượng. 29 điểm có alias. Loader áp override trước khi kiểm tra và ghi snapshot. |
| Hồ sơ rà soát golden | [Ứng viên tọa độ](data/poi/danang_golden.candidates.json), [biên bản rà soát](data/poi/danang_golden.review.md) | Có 13 khóa cần tìm ứng viên trong JSON. Ghi lại đối chiếu Nominatim/Overpass và quyết định sửa ghim. Các ứng viên, cache truy vấn và [3 override ảnh](data/poi/image_overrides.csv) không tạo thêm POI. |
| Overture Việt Nam thô | `.local/poi/overture/raw-vn-bbox-2026-10-21.0.parquet` và manifest cạnh file | Release `2026-10-21.0`, 246.135.424 byte. Đếm trực tiếp được 2.288.379 dòng, 2.288.379 ID phân biệt. Vùng bao đất liền và hai vùng đảo được tải trước khi lọc biên giới. Các cột gồm tên, hình học, taxonomy, địa chỉ, trạng thái hoạt động, confidence và nguồn cấp phép. Trạng thái đóng/mở kinh doanh không cho biết giờ mở cửa theo ngày. |
| Overture sau chuẩn hóa | `.local/backups/worktree-cleanup-20261205/Wolfari-backend-ov.zip` → `.local/poi/overture/build-2026-10-21.0/pois.parquet` | Đếm trực tiếp **1.218.583** dòng, cùng số `wolfari_key` và GERS ID phân biệt, **34** mã tỉnh, **30** mã loại, **11** nhóm tìm kiếm. Có 50.426 POI nhóm `tourism`, 175.512 `restaurant`, 144.294 `cafe`, 57.772 `accommodation`, 165.172 `other`. 772.143 dòng có `activity_type`. Đây là danh mục nhiều loại hình, không phải tất cả đều là điểm tham quan. |
| Snapshot gộp trong báo cáo DB | Cùng ZIP → `.local/poi/reports/gates-golden-overture-vn-2026-10-21.0-20261118.json` | **1.218.632 = 1.218.583 + 49**. Riêng mã tỉnh 48 có **68.581 = 68.532 Overture + 49 golden**. Báo cáo giữ đủ 49 golden so với snapshot nguồn. Đối chiếu riêng file golden dùng để build với CSV + override hiện tại cũng khớp 49/49 về khóa, tên Việt/Anh, alias, loại và tọa độ. |
| Dữ liệu bản đồ có thể bổ sung | `.local/backups/worktree-cleanup-20261205/Wolfari-backend-demo-2.zip` → `.local/poi/images/vietnam-261121.osm.pbf` | Bản trích OSM Việt Nam của Geofabrik. Có thể tra tag theo **loại đối tượng + OSM ID**. Đã đo độ phủ giờ mở cửa cho các golden còn giữ `osm_ref` ở mục 4. |
| Mạng đường và kết quả route | `.local/osrm/vietnam-latest.osrm.*`, [RouteService](apps/travel-intelligence-service/src/route.service.ts) | Máy có 26 file dữ liệu OSRM. Travel gọi dịch vụ định tuyến khi cần, cache kết quả trong `travel_db.provider_cache`. Chưa thấy ma trận thời gian đi sẵn giữa mọi POI hoặc bộ số đo giao thông thực tế. |
| Dữ liệu thuộc từng Trip | [Schema trip_db](apps/trip-workspace-service/migrations/V001.sql), [ngày chưa có giờ](apps/trip-workspace-service/migrations/V003.sql) | `trips`, `selected_locations`, `activities` mới xác định người dùng chọn điểm nào, trong ngày nào, có bao nhiêu thời gian. Địa điểm đã chọn là bản chụp theo Trip. Một chuyến có thể chứa địa điểm Wolfari, Geoapify hoặc nhập tay. |

Ảnh POI hỗ trợ nhận diện trên giao diện. Tài liệu pilot ghi 28/49 golden có ảnh chính, quan hệ ảnh nằm ở Travel DB và ảnh ở MinIO. Dữ liệu thời tiết và rule packing/dress đã có cho FR-DS03. Hai chức năng core ở đây dùng Plan, giờ và route. SRS yêu cầu rule/heuristic có thể kiểm thử, không đòi tập huấn luyện ML hoặc nhãn “hành trình tối ưu”. [Ảnh POI](docs/architecture/poi-images.md) · [Rule DSS hiện tại](apps/travel-intelligence-service/src/dss/rules.ts).

## 3. Đã làm sạch những gì?

### Golden Đà Nẵng

| Kiểm tra trên 49 dòng | CSV ban đầu | Sau override, đúng cách loader nạp |
| --- | ---: | ---: |
| Có đủ lat/lon | 44 | 49 |
| `coord_verified=true` | 0 | 49 |
| Có mã đối tượng OSM | 44 | 36 |
| Có thời lượng ghé dương | 49 | 49 |
| Có nội dung `opening_hours` / có `hours_verified=true` | 0 / 0 | 0 / 0 |
| Khóa trùng / tên Việt trùng sau chuẩn hóa | 0 / 0 | 0 / 0 |
| Cặp dùng đúng cùng một tọa độ | 0 | 1 |

49 override có hiệu lực, trong đó 13 nhập cặp tọa độ thủ công. Loader bỏ `osm_ref` cũ khi thay ghim để giữ đúng nguồn gốc. Dry-run của loader chấp nhận **49/49**, bỏ qua **0**. `coord_verified` là kết quả duyệt được lưu trong repo. Hai cột `verified_by`, `verified_at` của CSV gốc đều trống cả 49 dòng. Thời lượng 20–360 phút là thời lượng điển hình, cần phân biệt với giờ cố định do người dùng đặt. [Loader](scripts/poi/load-golden.mjs) · [Quy tắc override](scripts/poi/overrides.mjs).

Cặp cùng tọa độ là **Cầu tàu Tình Yêu** và **Cá Chép Hóa Rồng** tại `16.062925, 108.229816`. Ghi chú duyệt nói rõ dùng ghim tượng cho cầu tàu ở gần. Đây là hai điểm có tên và khóa riêng. Khi lập lịch phải giữ cả hai nếu người dùng chọn cả hai. Hai ghim trùng nhau cũng làm giảm độ chính xác của ước lượng chặng đi bộ giữa chúng. [Quyết định duyệt tọa độ](data/poi/danang_golden.overrides.csv).

### Overture toàn quốc

| Bước của release 2026-10-21.0 | Kết quả của lần build được lưu |
| --- | ---: |
| Đầu vào thô | 2.288.379 |
| Trong polygon 34 tỉnh + vùng đệm ven bờ ≤300 m | 1.703.597 + 11.030 = 1.714.627 |
| Còn sau lọc trạng thái đóng cửa, tên hỏng và loại không phù hợp | 1.220.726 |
| Bản ghi Overture khớp với golden có sẵn | 32 bản ghi → 21 điểm golden |
| Cặp Overture ứng với quy tắc trùng / bản ghi gộp đi | 2.133 cặp / 2.111 bản ghi |
| POI Overture còn riêng | **1.220.726 − 32 − 2.111 = 1.218.583** |

Ghép golden yêu cầu cùng nhóm tìm kiếm, cách ≤150 m và tên giống theo trigram ≥0,60 hoặc khớp alias. Gộp Overture nội bộ yêu cầu cùng nhóm, cách ≤30 m, tên chuẩn hóa bằng nhau hoặc trigram ≥0,85. Bản có confidence cao hơn được giữ, hòa thì ưu tiên ID nhỏ hơn. Các GERS ID nguồn đi theo bản giữ lại. File sau lọc có **1.220.694 ID nguồn phân biệt** trong trường `sources`; cộng 32 GERS ID ghép golden đối soát đủ 1.220.726 bản ghi sau lọc. Phạm vi và ngưỡng nằm trong [mã build](scripts/poi/overture-build.mjs), [taxonomy](scripts/poi/overture-taxonomy.mjs) và [mã nạp](scripts/poi/overture-load.mjs).

**Kiểm tra phần trùng còn sót.** Báo cáo DB ghi 0 cặp. Lần kiểm này đọc lại toàn bộ Parquet sau lọc, so các cặp cùng nhóm có tên bằng nhau sau chuyển chữ thường, bỏ dấu và quy đổi “đ”, dùng khoảng cách Haversine trên tọa độ 6 số thập phân. Kết quả cũng là **0 cặp ≤30 m**. Phép đo không bao quát tên khác ngôn ngữ, cách viết khác, sai nhóm, ghim lệch xa, hoặc hai cơ sở khác nhau bị ghép nhầm. Báo cáo build liệt kê **5 lượt ghép golden có điểm giống tên thấp** để duyệt. [Kiểm tra chất lượng của repo](scripts/poi/gates.mjs).

**Độ chính xác vị trí và nguồn.** Parquet sau lọc không có dòng thiếu tọa độ, tên Việt hiển thị, license, attribution hoặc danh sách nguồn. Kiểm đếm lại cho thấy **14.651 POI tại 393 tọa độ** có ít nhất 20 điểm cùng ghim. Loader đánh dấu `coord_pileup` và truy vấn khám phá theo bbox ẩn các điểm này; tìm bằng tên vẫn có thể gặp. POI Overture được nạp tier 9, `coord_verified=false`. Có mã tỉnh và tọa độ hợp lệ chưa chứng minh đó là cổng vào có thể dùng để tính giờ đến. Các gate chỉ lập báo cáo. [Schema catalogue](apps/travel-intelligence-service/migrations/V003.sql) · [Quyết định về ghim dồn](docs/architecture/poi-overture.md).

Khi tìm trực tuyến, Travel còn lọc kết quả Geoapify gần một POI catalogue trong 75 m nếu tên/alias khớp theo quy tắc của service. Khi lưu vào Trip, mã provider + place ID đã tồn tại có thể trả lại địa điểm cũ. Đây là hai bước chống lặp ở kết quả tìm kiếm và ở Trip. Chúng không đo thêm độ sạch của Parquet, cũng không ngăn hai activity hợp lệ ghé lại cùng địa điểm. [Lọc kết quả tìm](apps/travel-intelligence-service/src/poi-catalog.ts) · [Lưu địa điểm vào Trip](apps/trip-workspace-service/src/planning/location.service.ts).

## 4. Khoảng trống dữ liệu từ POI tới DSS

| Đầu vào core | Thực tế trong backend | Hệ quả |
| --- | --- | --- |
| Điểm được chọn và tọa độ | Token chọn nơi được ký theo actor/Trip. Với kết quả Wolfari, `provider_place_id = wolfari_key`. Trip lưu ID địa điểm riêng. Snapshot recommendation hiện lọc bỏ địa điểm thiếu tọa độ và chỉ gửi `id`, `name`, `coordinates`. | DS02 cần bảo toàn cả ID thiếu tọa độ để giải thích vì sao chưa xếp. DS04 vẫn có thể kiểm overlap cho activity thiếu địa điểm, đồng thời ghi nhận chặng chưa kiểm tra. |
| Giờ mở cửa | `travel_db.pois.opening_hours` là text có `hours_verified`; `trip_db.selected_locations.opening_hours` là JSONB; proto `SelectedLocation` có `OpeningPeriod(weekday, opens_at, closes_at)`. Danh sách cột catalogue chưa đọc giờ. Cả nhánh catalogue và Geoapify hiện trả `opening_hours: []`. Token và lệnh lưu địa điểm theo token không truyền/ghi giờ. | Chỉ điền CSV sẽ chưa đủ. Cần đưa dữ liệu có nguồn qua tìm kiếm → chọn/lưu → snapshot nội bộ. Quy ước rõ ngày trong tuần, nhiều khoảng/ngày, ngày đóng, qua nửa đêm, múi giờ và trạng thái chưa xác minh. |
| Thời lượng ghé | Golden có đủ 49 giá trị. Search có thể trả `typical_duration_min`, nhưng token và snapshot DSS hiện không giữ trường này. Parquet Overture sau lọc không có cột này. | Activity đã có cặp giờ thì dùng thời lượng đã đặt. Với điểm chưa có giờ, cần truyền thời lượng điển hình hoặc cho biết thiếu/ước lượng kèm nguồn. Tránh tính một lượt ghé thiếu dữ liệu thành 0 phút. |
| Thời gian khả dụng, giờ cố định | Snapshot đã có timezone, đầu/cuối Trip, `scheduled_date`, `starts_at`, `ends_at`, `position` và liên kết tới địa điểm. `scheduled_date` biểu diễn ngày chưa có giờ. Chưa thấy trường riêng cho giờ rảnh mỗi ngày, điểm xuất phát, cờ khóa giờ hay travel mode từng chặng trong luồng recommendation. | Khi thiết kế DS02 cần chốt cách xác định cửa sổ theo ngày và điểm bắt đầu. Có thể xem cặp giờ do người dùng đặt là mốc cố định cho MVP. Không suy ra cả ngày rảnh từ việc thiếu hour. |
| Thời gian di chuyển | OSRM nhận **2–25 tọa độ theo thứ tự** và mode `DRIVING/WALKING/CYCLING`. Trả tổng `distance_m`, `duration_seconds`, geometry và metadata. Cache 7 ngày theo mode + dãy tọa độ có thứ tự. Có stale fallback và trạng thái không có tuyến/lỗi. | DS04 cần A→B cho từng cặp liên tiếp. DS02 cần so sánh A→B với A→C và xét cả chặng tới mốc cố định kế tiếp. Kết quả route nhiều điểm hiện không trả thời gian từng leg hoặc ma trận. Dùng chặng hai điểm có cache hoặc bổ sung adapter ma trận nếu đo thấy cần. |

Điểm nối cụ thể nằm ở [catalogue → token](apps/travel-intelligence-service/src/poi-catalog.ts), [response Places](apps/travel-intelligence-service/src/places.service.ts), [kiểu token](packages/common/src/place-selection.ts), [Trip lưu selected location](apps/trip-workspace-service/src/planning/location.service.ts), [Trip dựng snapshot](apps/trip-workspace-service/src/planning/recommendation.service.ts), [proto Trip](packages/contracts/proto/wolfari/trip/v1/trip.proto) và [proto Travel](packages/contracts/proto/wolfari/travel/v1/travel.proto).

**Nguồn giờ mở cửa có thể khai thác ngay.** Đọc trực tiếp PBF trong bản sao lưu bằng DuckDB Spatial, tìm lại được **36/36** OSM ref còn hiệu lực sau override. **7/36** đối tượng có tag `opening_hours`, tức có ứng viên khớp trực tiếp cho **7/49** golden. 13 ghim thủ công cần đối chiếu thực thể theo cách khác trước khi gán giờ. Toàn bộ PBF có **10.741 đối tượng OSM** mang tag giờ không rỗng, bao gồm nhiều loại đối tượng ngoài catalogue Wolfari.

| Khóa golden khớp trực tiếp | Tag trong PBF ngày 21/11/2026 |
| --- | --- |
| `dn-art-in-paradise` | `Mo-Su 09:00-22:00` |
| `dn-bao-tang-da-nang`, `dn-bao-tang-my-thuat` | `08:00-17:00` trên từng đối tượng |
| `dn-cau-rong` | `24/7` |
| `dn-cho-dem-son-tra` | `Mo-Su 18:00-23:00` |
| `dn-cho-han` | `Mo-Su 06:00-19:00` |
| `dn-my-son` | `Mo-Su 06:00-18:00` |

Đây là dữ liệu ứng viên từ bản trích lịch sử. Trước khi đưa vào golden cần kiểm tra đúng đối tượng, ý nghĩa của giờ, nguồn và ngày xác minh. Ví dụ, thời gian qua cầu có thể khác giờ biểu diễn. **Bảo tàng Chăm** có thời lượng 90 phút trong golden, Chợ Hàn có 60 phút. Mốc “Bảo tàng Chăm đóng 17:00” là ví dụ nghiệm thu trong SRS; phép nối PBF ở trên không tìm được tag giờ cho chính mã bảo tàng này. Khi dùng ví dụ đó để test, phải gắn nhãn fixture.

## 5. FR-DS02 · Đề xuất thứ tự ghé thăm

**Hợp đồng đích.** Theo API067, Member gọi `POST /api/v1/trips/{trip_id}/recommendations/route-order` với `scope` và `expected_plan_version`, nhận `201 Recommendation`. Scope có thể gồm ngày, ID địa điểm đã chọn, ID activity thuộc Trip. Travel đề xuất theo ngày/khu vực, giữ mốc cố định, xét thời lượng, giờ mở cửa, thời gian khả dụng và thời gian đi. Kết quả phải có thứ tự khả thi, lý do và danh sách chưa xếp. Member preview, Plan Editor mới Apply. [SRS §5.4, AC-DS02](docs/Wolfari_SRS_v2.3_ChinhThuc.docx) · [API067 và RecommendationScope](docs/Wolfari_DDL_API_Event_Specification_v1.1_ChinhThuc.docx).

**Phần đã có để tái sử dụng.** Gateway xác thực; Trip kiểm membership và chụp Plan nhất quán bằng transaction `REPEATABLE READ, READ ONLY`, rồi mới gọi Travel. Travel tính proposal. Trip lưu `recommendation_receipts` với version, hash, rule version, expiry 30 phút. Luồng Apply đang có kiểm Editor, trạng thái, version và idempotency, ghi audit/outbox cùng transaction. `GetRecommendation` chỉ nhận lời gọi từ Trip; Travel có thể dùng `RouteService` nội bộ. [Phân quyền RPC](apps/travel-intelligence-service/src/recommendation.grpc.ts) · [Preview và Apply của Trip](apps/trip-workspace-service/src/planning/recommendation.service.ts).

**Phần phải triển khai.** Gateway hiện chỉ có preview chung với type `PACKING`, `DRESS_CODE`, `ALL` và tham số `date/activity_ids`. Travel hiện gọi Weather và rule packing/dress. Proto đã khai báo `scope.selected_location_ids` và nhánh `ProposalItem.activity`, nhưng đường chạy chưa xử lý đề xuất thứ tự. Trip chỉ lưu/apply item packing/dress. Chưa thấy handler API067, heuristic xếp điểm, danh sách chưa xếp hay nhánh Apply cho hoạt động. Hash hiện tại phụ thuộc version Plan, type/scope, các ngưỡng và weather; cần xác định các đầu vào route, giờ và thời lượng dùng cho phương án DS02. [Gateway hiện tại](apps/api-gateway/src/recommendation-proxy.ts) · [OpenAPI hiện tại](docs/api/recommendations.openapi.json) · [Travel RecommendationService](apps/travel-intelligence-service/src/recommendation.service.ts).

**Hướng thực hiện bám SRS**

1. Trip xác nhận scope thuộc đúng Trip và version, gửi snapshot có đủ điểm đã chọn, giờ, nguồn, thời lượng và dữ liệu thiếu. Phân biệt `selected_location_id` với `activity_id`; xác định cách biểu diễn điểm được chọn nhưng chưa có activity để Apply. Cho biết mode và phạm vi ngày đang xét.
2. Travel chia theo ngày/khu vực, coi giờ đã cố định là mốc. Trong từng khoảng trống, xét điểm kế tiếp theo thời gian đi đường, giờ có thể vào và thời lượng ghé. Chỉ xếp khi còn kịp tới mốc kế tiếp. Nếu bằng điểm, dùng quy tắc phụ ổn định để cùng đầu vào cho cùng kết quả. SRS chấp nhận heuristic nearest-neighbor, không yêu cầu tối ưu toàn cục.
3. Trả ID theo thứ tự và lý do người dùng hiểu được. Mỗi điểm ngoài phương án có lý do, chẳng hạn đến sau giờ đóng, không đủ thời lượng, thiếu tọa độ hoặc chưa có route. Giờ mở cửa thiếu phải hiện **“chưa xác minh”**. Kèm nguồn, `fetched_at`, stale, rule version, input hash, base Plan version và thời điểm tạo.
4. Preview/Ignore giữ nguyên Plan. Apply chỉ ghi phần được chọn; lựa chọn đổi thứ tự phải giữ giờ, còn giờ mới phải được preview và chọn rõ. Đáng chú ý, lệnh kéo-thả `REORDER_ACTIVITIES` hiện yêu cầu hoán vị các activity và **có thể xóa `starts_at/ends_at`** nếu thứ tự mới ngược thời gian trong ngày. Gọi thẳng lệnh này cho DSS sẽ có trường hợp vi phạm AC-DS02. Cần đường Apply giữ giờ và kiểm lại scope, TTL, version, quyền, idempotency trong transaction. [Nhánh reorder](apps/trip-workspace-service/src/planning/plan.service.ts) · [Điều kiện xóa giờ khi kéo-thả](apps/trip-workspace-service/src/planning/order-times.ts).

## 6. FR-DS04 · Cảnh báo xung đột lịch

**Hợp đồng đích.** Theo API069, Member gọi `POST /api/v1/trips/{trip_id}/schedule-validation` với `expected_plan_version`. Trả `200 ScheduleWarnings` gồm `plan_version`, `warnings[{code, activity_ids, message, missing_minutes?}]` và `unchecked_routes[]`. Người có quyền sửa vẫn có thể lưu một lịch xung đột sau cảnh báo. Validation không có thao tác Apply và không tự dời activity. Chưa thấy endpoint, RPC/handler hoặc bộ luật end-to-end tương ứng trong runtime hiện tại. [SRS §5.4, AC-DS04](docs/Wolfari_SRS_v2.3_ChinhThuc.docx) · [API069 và ScheduleWarnings](docs/Wolfari_DDL_API_Event_Specification_v1.1_ChinhThuc.docx) · [Danh mục API runtime](docs/api/runtime-inventory.json).

| Phép kiểm | Dữ liệu và cách xử lý |
| --- | --- |
| Giờ hợp lệ | Plan đã kiểm hai đầu giờ cùng có hoặc cùng rỗng, kết thúc sau bắt đầu và nằm trong Trip. Một activity chỉ có ngày là chưa biết giờ. Đây là kiểm tra cấu trúc từng activity. [Hàm validateTimes](apps/trip-workspace-service/src/planning/plan.service.ts). |
| Hai khoảng chồng nhau | Với hai activity có giờ, kiểm `A.start < B.end && B.start < A.end`. Khoảng nửa mở `[start,end)` cho phép A kết thúc đúng lúc B bắt đầu. Cần xét cả activity dài phủ lên nhiều activity khác. Có thể chạy hoàn toàn từ Trip snapshot dù OSRM lỗi. |
| Không đủ thời gian đi | Với cặp liên tiếp đã xác định được theo lịch, lấy route có hướng từ điểm A tới B và đúng mode. So sánh bằng giây trước khi hiển thị phút. Nếu A kết thúc 15:00, B bắt đầu 15:10, route 45 phút thì thiếu **35 phút**. Nếu hai giờ chạm nhau vẫn có thể thiếu toàn bộ thời gian đi. |
| Không đủ dữ liệu | Thiếu ghim, mode chưa cấu hình, provider lỗi hoặc không có tuyến thì ghi chặng vào `unchecked_routes` và nêu **“chưa kiểm tra di chuyển”**. Activity thiếu giờ cần hiện phần kiểm tra bị bỏ qua. Route cache cũ phải có nhãn stale. Đường chim bay không thay thế thời gian đường bộ. |
| Hậu điều kiện | Trả warning gắn đúng ID và version đã kiểm. Giữ nguyên thứ tự, giờ, `plan_version` và `export_revision`. Sau khi người dùng sửa giờ, tính lại từ snapshot mới. Cảnh báo advisory không nới quy tắc từ chối giờ sai cấu trúc. |

Hàm `conflictingOrderTimes` hiện phục vụ kéo-thả và xét thứ tự giờ bắt đầu trong một ngày. Nó không so khoảng kết thúc với hoạt động khác, không gọi route và không trả số phút thiếu. Nơi tích hợp phù hợp là Trip chụp Plan và kiểm quyền, Travel tính cảnh báo từ snapshot cùng adapter route, Gateway trả DTO advisory. Không cần truy vấn lại toàn kho POI để phát hiện overlap. [Order-times](apps/trip-workspace-service/src/planning/order-times.ts) · [Route adapter và các trạng thái lỗi/cache](apps/travel-intelligence-service/src/route.service.ts).

## 7. Thứ tự triển khai và ca nghiệm thu

**Ưu tiên đề xuất:** triển khai DS04 trên snapshot hiện có để kiểm overlap và chặng A→B trước. Việc đó tạo phần lấy route có hướng, xử lý thiếu dữ liệu và fixture thời gian dùng chung cho DS02. Song song, chọn một nhóm golden có nguồn giờ kiểm được, chuẩn hóa giờ/thời lượng và truyền xuyên qua luồng lưu địa điểm. Sau đó làm preview DS02, cuối cùng nối Apply an toàn. FR-DS01 chỉ được dùng ở phần vòng đời mà DS02 phụ thuộc; FR-DS03 nằm ngoài kế hoạch này.

| Ca nghiệm thu cần có | Kết quả mong đợi |
| --- | --- |
| DS04 · Sơn Trà 14:00–15:00, Hội An 15:10–16:00, fixture route 45 phút | Báo thiếu **35 phút**, trỏ đúng hai activity; không sửa lịch. Đổi giờ B để đủ 45 phút rồi chạy lại thì hết cảnh báo chặng. |
| DS04 · Hai activity chạm mốc, hai activity overlap, một activity dài phủ hai activity ngắn | Chạm mốc không sinh overlap. Hai ca sau chỉ rõ các cặp thực sự overlap. Chặng giữa hai điểm khác nhau vẫn được kiểm riêng. |
| DS04 · Thiếu giờ, thiếu vị trí, không có tuyến, route stale | Trả phần kiểm được cùng lý do phần chưa kiểm. Việc chạy validation không đổi version; Editor vẫn lưu được xung đột advisory. |
| DS02 · Bảo tàng Chăm, Chợ Hàn và một activity có giờ cố định | Với **giờ đóng/route do fixture quy định**, đưa ra thứ tự, giải thích bằng giờ và đường đi, giữ nguyên mốc cố định. Đến sau giờ đóng hoặc ghé xong không kịp thì trả điểm chưa xếp có lý do. |
| DS02 · Giờ mở cửa rỗng, điểm không có ghim, nhiều lượt ghé cùng địa điểm | Hiện “chưa xác minh” cho giờ rỗng. Đối soát hết các ID trong scope, trình bày điểm chưa xếp. Giữ riêng từng lượt ghé đã có trong Plan. |
| DS02 · Quyền và ghi Plan | Member có thể preview; chỉ Plan Editor Apply. ID ngoài Trip bị từ chối. Preview/Ignore không đổi Plan. Apply reorder giữ nguyên cặp giờ cũ. TTL hết hoặc Plan đổi version thì yêu cầu preview lại. Retry cùng ý định trả lại kết quả cũ, không ghi lần hai. |

Các số phút dùng làm đầu bài kiểm thử phải có mode, đầu/cuối chặng, dữ liệu giả lập hay thật và thời điểm lấy. Bộ kiểm thử luật có thể ổn định bằng fixture. Lượt nghiệm thu tích hợp cần chạy thêm với Trip DB, Travel DB và OSRM thật để kiểm đường truyền dữ liệu và trạng thái provider.

## 8. Bằng chứng kiểm tra và cách đối soát lại

| Kiểm tra thực hiện ngày 05/12/2026 | Kết quả |
| --- | --- |
| SHA-256 SRS, ERD và DDL/API/Event | Khớp cả 3 giá trị trong [manifest tài liệu](docs/SHA256SUMS.txt). |
| CSV golden + overrides bằng loader của repo | **PASS 49/49**, bỏ qua 0, 49 tọa độ có cờ đã duyệt sau override. |
| Raw Overture / Parquet sau lọc | SHA-256 khớp từng manifest: raw `5bab084d1c3419536d87e408fca20694178280322724448b9e2cdf7c9ef716ba`, sau lọc `62b55d6922b5e72d6b899b16be15dcb071dd060382164981ee27fe0a7f910a1c`. Đếm trực tiếp dòng, khóa, nguồn, tọa độ dồn và cặp gần cùng tên. Các số trung gian lọc/gộp lấy từ `filter-2026-10-21.0.json` trong ZIP. |
| PBF OSM | MD5 khớp provenance lưu kèm `e43acd287fa656a6df42d48c7873c530`. Đã đọc tag từ PBF, chỉ nối 36 ref còn hiệu lực theo cặp `kind/id`. |
| Unit test hiện có | **225/225 PASS, 11 file** bao phủ loader/override/taxonomy, catalogue/Places, Route, rules và recommendation ở Travel, Trip, Gateway, cùng order-times. Các bài test này kiểm phần nền hiện có. |
| E2E của API067/API069, live provider, DB active, CI và production | **Chưa xác minh.** Không tìm thấy hai handler core trong checkout. Docker Engine local không khả dụng để đọc snapshot active. |

Tại gốc repo, hai lệnh sau kiểm tra golden và liệt kê snapshot. Lệnh thứ hai cần môi trường đã cấu hình kết nối được tới `travel_db`.

```powershell
corepack pnpm poi:load --dry-run
corepack pnpm poi:snapshots
```

Để kiểm độc lập số lượng runtime, chạy truy vấn chỉ đọc sau **trên đúng `travel_db` của môi trường muốn báo cáo**. Nếu chưa có snapshot active, truy vấn trả về 0 dòng. Cột giờ và thời lượng đếm giá trị có nội dung trong snapshot đó.

```sql
SELECT s.version, count(p.id) AS pois,
       count(*) FILTER (WHERE p.tier IN (1, 2, 3)) AS golden,
       count(*) FILTER (WHERE p.source_dataset = 'overture') AS overture,
       count(*) FILTER (WHERE nullif(trim(p.opening_hours), '') IS NOT NULL) AS with_hours,
       count(*) FILTER (WHERE p.hours_verified) AS hours_verified,
       count(p.typical_duration_min) AS with_visit_duration,
       count(*) FILTER (WHERE p.coord_pileup) AS pileup
FROM poi_snapshots s
LEFT JOIN pois p ON p.snapshot_id = s.id
WHERE s.is_active
GROUP BY s.id, s.version;
```

Để đối soát offline, dùng DuckDB đọc file raw hoặc `pois.parquet` lấy từ đúng ZIP ở mục 2. Ví dụ dưới đây chạy trong thư mục chứa bản `pois.parquet` sau lọc. 49 golden nằm ở lớp riêng nên không có trong số đếm của truy vấn này.

```sql
SELECT count(*) AS overture_pois, count(DISTINCT wolfari_key) AS unique_keys,
       count(DISTINCT gers_id) AS unique_gers_ids,
       count(DISTINCT province_code) AS provinces,
       count(activity_type) AS with_activity_type
FROM read_parquet('pois.parquet');
```
