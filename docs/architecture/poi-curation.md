# Tuyển chọn điểm du lịch (POI curation)

Snapshot POI giữ nguyên bản ghi nguồn. Lớp tuyển chọn nằm bên ngoài `pois` và trả lời hai câu hỏi cho nhóm du lịch (50.475 mã):

- Mã này có nên xuất hiện khi khám phá không: `ELIGIBLE`, `REVIEW` (xếp cuối) hay `EXCLUDED` (ẩn khỏi khám phá, vẫn tìm được bằng tên; nơi thờ tự có thêm điều kiện ở dưới).
- Những mã nào cùng chỉ một địa điểm: `SAME`, `COMPONENT` (bộ phận bên trong), `ACCESS_POINT` (cổng, bến).

Mã không có dòng quyết định giữ hành vi mặc định. Bảng lưu trữ: migration `V011`, `V012` (giờ mở cửa) và `V014` (hồ sơ địa điểm, người duyệt) của travel-intelligence.

## Tệp quyết định

`data/poi/curation/` là nguồn duy nhất, đọc được bằng diff:

| Tệp | Nội dung |
| --- | --- |
| `rules.json` | Cụm từ và danh mục theo từng quy tắc, danh sách bảo vệ, từ chỉ điểm đến |
| `businesses.json` | Quy tắc cho nhà hàng, cà phê và lưu trú |
| `roles.csv` | Quyết định vai trò theo từng mã |
| `reviewed.csv` | Các mã đã đọc tên và kết luận không phải điểm đến, trùng hoặc ghim lệch; luôn là `EXCLUDED` |
| `coordinates.csv` | Vị trí đúng của mã bị ghim sai: tọa độ, mã tỉnh, khu vực, nguồn. Mã phải có dòng không bị loại trong `roles.csv` |
| `hours.csv` | Giờ mở cửa theo mã: giờ trong tuần, nguồn, tham chiếu, ngày thu thập |
| `entities.csv`, `members.csv` | Thực thể, mã chính, tên thường gọi, quan hệ của từng mã |
| `pairs.csv` | Cặp đã xem và giữ riêng (`KEEP_SEPARATE`) hoặc chưa kết luận (`UNSURE`) |
| `planning/<mã tỉnh>.csv` | Hồ sơ địa điểm cho trình lập lịch, xem [mục riêng](#hồ-sơ-địa-điểm) |
| `approval.json` | Ai duyệt, ngày nào, phạm vi và cơ sở của việc duyệt |
| `landmarks.csv` | 34 cụm tên của báo cáo kiểm tra §8.2, chỉ dùng để đo |

Kết quả hàng loạt không commit. `build` dựng lại đúng cùng nội dung, và mã release lấy từ hash nội dung.

`decided_by` ghi đúng cách quyết định: `rule:<tên>` hoặc `model-review:<ngày>`. `model-review` nghĩa là mô hình đọc tên, metadata và ảnh; **không phải xác minh thực địa**. Người duyệt thật ghi `person:<ngày>`.

Chủ dự án xác nhận ngày 27/12/2026 rằng cả nhóm đã duyệt các địa điểm và chấp nhận sai sót nếu có. `approval.json` ghi việc này một lần; `build` chép vào `manifest.approval`, `load` ghi thêm vào hai cột `approved_by`, `approved_on` của `poi_curation_releases`. Hệ quả:

- Mọi mã còn ở `REVIEW` thành `ELIGIBLE`. Lý do và cách quyết định ban đầu giữ nguyên, `evidence.approved_from` ghi trạng thái cũ.
- `EXCLUDED` là một quyết định nên giữ nguyên, trừ khi mã có hồ sơ riêng.
- `coord_verified` và các cột nguồn không đổi: không ai đi khảo sát thực địa.
- Xóa tệp thì release sau trở lại chưa duyệt.

## Nguyên tắc

- So khớp trên tên còn dấu (chùa ≠ chữa, thác ≠ thạc). Dạng không dấu chỉ dùng khi không trùng từ khác.
- Quy tắc chỉ loại khi tên nói rõ nhà ở, cửa hàng, dịch vụ hoặc quảng cáo. Mã golden, có ảnh đã duyệt, có định danh ngoài hoặc có tên di tích, bảo tàng, chùa… thì tối đa bị chuyển sang `REVIEW`.
- Nơi thờ tự (nhóm `temple`, hoặc tên bắt đầu bằng chùa, đền, đình, nhà thờ…) cần bằng chứng mới được đề xuất: ảnh đã duyệt, định danh ngoài, golden hoặc quyết định tay. Thiếu bằng chứng thì `EXCLUDED` (`worship_without_evidence`), kể cả khi tên có chữ "di tích"; vẫn tìm được bằng tên. Nơi nổi tiếng mà thiếu ảnh phải được thêm vào `roles.csv`.
- Ngoài nhóm du lịch, bản ghi có tên bắt đầu bằng chùa, đền, nhà thờ, giáo xứ… (đủ dấu) là nơi thờ tự bị nguồn xếp nhầm: `EXCLUDED` (`worship_filed_elsewhere`) theo cùng điều kiện bằng chứng. Chữ "Đình" đứng riêng không tính, vì còn là tên người trên biển hiệu; danh sách từ và ngoại lệ ở `rules.json`.
- Khi tìm bằng tên, nơi thờ tự `EXCLUDED` chỉ trả lời nếu câu tìm có từ chỉ nơi thờ tự ("chùa Bằng"), trùng đúng tên, hoặc có dưới 3 kết quả khác; trường hợp cuối thì xếp sau cùng (`quietWorship` trong `poi-catalog.ts`).
- Nhà hàng, cà phê, lưu trú (`businesses.mjs`) chỉ có dòng quyết định khi bị loại. Lý do: tên nói rõ ngành khác, địa chỉ, nhà trọ dài hạn hoặc quảng cáo; bản sao cùng tên trong 150 m; nguồn tự chấm độ tin cậy dưới 0,3, hoặc dưới 0,6 khi tên không có chữ nào về ăn uống, lưu trú. Mã có ảnh hoặc định danh không bị loại.
- Thứ tự ưu tiên: hồ sơ địa điểm, rồi `roles.csv`, rồi thực thể, rồi `reviewed.csv`, rồi quy tắc. Các mã `SAME` luôn cùng trạng thái, trừ mã trùng của một nơi có hồ sơ: chúng bị ẩn.
- Không tự gộp theo tên hay khoảng cách. Mỗi thành viên có lý do và bằng chứng riêng.
- Tên của mã trong CSV phải khớp snapshot; nếu nguồn đổi tên, `build` dừng và yêu cầu duyệt lại dòng đó. Riêng `reviewed.csv`: dòng đã cũ bị bỏ qua, mã đó quay về quy tắc, và số dòng cũ nằm ở `stale_reviews` trong manifest.

## Lệnh

```
corepack pnpm poi:curation candidates   # hàng đợi cần xem, kèm tín hiệu Overture (đọc Parquet)
corepack pnpm poi:curation build        # dựng release vào .local/poi/curation/<release>
corepack pnpm poi:curation report       # đo trước/sau, danh sách mã rời top 10
corepack pnpm poi:curation sample --status EXCLUDED --count 300 --seed <x>
corepack pnpm poi:curation coverage     # độ phủ dữ liệu theo tỉnh, chỉ đọc
corepack pnpm poi:curation load         # nạp, chưa kích hoạt; chạy lại không đổi gì
corepack pnpm poi:curation verify       # so DB với tệp và kiểm tra bất biến
corepack pnpm poi:curation activate
corepack pnpm poi:curation rollback --to <release>|none
```

Sửa quyết định: sửa tệp, `build`, `report`, đọc mẫu, rồi `load`, `verify`, `activate`. Snapshot mới cần `build` lại; `load` và `activate` từ chối release dựng cho snapshot khác. Test: `node --test scripts/poi/curation/curation.test.mjs scripts/poi/curation/planning.test.mjs`.

## Hồ sơ địa điểm

Mỗi dòng của `planning/<mã tỉnh>.csv` là điều một người rành địa phương biết về một nơi: mức quan trọng, thời gian ghé, giờ mở cửa, giờ đẹp, mùa, bữa ăn, vé, lời khuyên. Ý nghĩa từng cột nằm trong [thiết kế trip planner](../implementation/travel-dss/design/TRIP_PLANNER.md#hồ-sơ-địa-điểm). Bảng `poi_planning` giữ hồ sơ theo release, nên bật và quay lại cùng các quyết định khác. Nội dung dựa trên hiểu biết chung và trang của địa điểm (cột `source`), chưa đi khảo sát.

- Nơi có hồ sơ là `ELIGIBLE`, kể cả khi quyết định cũ loại nó. `evidence.replaces_decision` ghi quyết định cũ.
- Giờ trong hồ sơ thắng `hours.csv`, có nguồn `team` và là ràng buộc cứng. Tọa độ thắng `coordinates.csv` và dời ghim qua `manifest.moved`. Đây là điểm xe tới được nên trình lập lịch coi là lối vào.
- Mã trong `same_as`, và mã `SAME` có sẵn của nơi đó, thành một thực thể mà mã chính là mã có hồ sơ. Chúng nhận cùng giờ, tọa độ, hồ sơ và bị ẩn khỏi khám phá, gợi ý. Chuyến đã lưu các mã này vẫn dùng được. Mã golden không bị ẩn mà gộp chung thẻ, và phải là mã chính nếu mã kia không phải golden.
- Vùng của một địa điểm lấy từ `province_code`, không từ đa giác tỉnh: đa giác dừng trước mép nước 90–200 m nên bãi biển và bến tàu nằm ngoài. Đa giác chỉ dùng cho nơi không có mã tỉnh. Ghim do người dùng tự dời không mượn vùng của danh mục.
- `priority` 1 (khách sạn, sân bay, nhà ga) không xuất hiện trong gợi ý.
- Vé không cộng dồn: Cầu Vàng nằm trong vé Bà Nà, các nhà cổ Hội An dùng chung một vé.
- Thẻ hiện tên trong danh mục. Muốn đổi sang tên quen dùng, thêm thực thể vào `entities.csv` và một dòng `SAME` cho mã chính vào `members.csv`; cách này cũng thêm được tên gọi khác để tìm ("Múa rối nước Thăng Long").

`build` dừng và nêu tối đa 30 lỗi kèm số dòng khi: mã không có trong kho, sai tên hoặc tỉnh, mã xuất hiện hai lần (kể cả trong `same_as`), giờ, giờ đẹp hoặc mùa sai cú pháp, giờ đẹp nằm ngoài giờ mở cửa cứng, tọa độ ngoài phạm vi các bản ghi của tỉnh, `tip` quá 90 ký tự.

### Thêm hoặc sửa một vùng

1. Tạo hoặc sửa `data/poi/curation/planning/<mã tỉnh>.csv`. `season` là cột tùy chọn (`3-9`, `10-12;1-3`), các cột khác bắt buộc có trong dòng đầu.
2. `node --test scripts/poi/curation/planning.test.mjs` kiểm tra cú pháp mà không cần DB.
3. `build`, rồi `report` (bảng "Ghim của hồ sơ địa điểm bị dời hơn 2 km") và `coverage` (bảng "Hồ sơ địa điểm") để đọc lại.
4. `load`, `verify`, `activate`. `activate` tự chạy `verify`. Dịch vụ đọc release đang bật ở mỗi yêu cầu, không cần khởi động lại.

```
node scripts/poi/curation/run.mjs build    --env <tệp .env của Travel>
node scripts/poi/curation/run.mjs load     --env <tệp .env của Travel>
node scripts/poi/curation/run.mjs activate --env <tệp .env của Travel>
node scripts/poi/curation/run.mjs rollback --env <tệp .env của Travel> --to <release>|none
```

`activate` in sẵn lệnh quay lại bản trước. `rollback` chỉ chuyển cờ, trả lại cả giờ, tọa độ và hồ sơ cũ, không xóa release nào.

### Phát hành lên production

Theo đúng thứ tự, vì bản Travel mới đọc bảng của `V014` và readiness yêu cầu bảng đó:

1. Phát hành mã cùng migration Travel `V014` theo [quy trình 65 lên 66](../../deployment/WINDOWS_CLI.md#nâng-bộ-65-migration-lên-66). Kiểm tra trước digest `RELEASE_65` trong `deployment/release-window.py`.
2. Dựng lại release cho snapshot production: mã release phụ thuộc snapshot, nên release dựng trên máy dev bị từ chối. Chạy `build`, `report`, `load`, `activate` với env của Travel trên máy chủ. Máy chạy `build` cần `packages/common/dist`.
3. Ghi lại mã release trước đó mà `activate` in ra. Nếu gợi ý hoặc lịch sai, `rollback --to` mã đó.
4. Kiểm tra `GET /api/v1/trips/{tripId}/places/highlights?province_code=48` và một lần lập lịch ở chuyến thử.

Bản Travel cũ vẫn chạy với `V014` và release mới, nhưng không biết hồ sơ và coi giờ nguồn `team` là ước lượng.

## Giờ mở cửa cho DSS (2026-12-23)

Release đang dùng trên DB dev: `cur-9a427a15-160d675c15e4`. Bản trước: `cur-9a427a15-8b28c0a87444`.

Snapshot không có giờ mở cửa cho mã nào, nên DSS không biết nơi nào đóng cửa. Chủ dự án chọn độ phủ cao nhất, chấp nhận độ tin cậy thấp và chỉ bỏ giờ quá sai thực tế. Vì vậy mọi giờ đều ghi rõ nguồn, và giờ ước lượng không bao giờ được coi là sự thật.

| Nguồn | Số mã | Cách DSS dùng |
| --- | --- | --- |
| `website`: trang của chính địa điểm | 848 | Ràng buộc cứng |
| `openstreetmap`: bản trích 21/11/2026, khớp theo tên, loại hình và khoảng cách | 3.068 | Ràng buộc cứng |
| `guide`: trang hướng dẫn du lịch hoặc báo, đã mở và đọc đúng giờ | 47 | Ưu tiên mềm |
| `knowledge`: kiến thức chung của mô hình, **chưa đối chiếu nguồn** | 290 | Ưu tiên mềm |
| `wolfari-estimate`: giờ điển hình theo tên và loại hình, tính lúc chạy, không lưu DB | mọi mã còn lại | Ưu tiên mềm |

Trong 2.134 mã `ELIGIBLE`: 447 mã có giờ riêng, 1.687 mã dùng giờ ước lượng.

- **Ràng buộc cứng**: nơi đóng cửa hôm đó không được xếp (`CLOSED_FOR_DATE`), như quy tắc sẵn có của DSS.
- **Ưu tiên mềm**: DSS xếp lượt ghé vào trong giờ và chờ tới lúc mở nếu được. Nếu không được, lượt ghé vẫn được xếp và có ghi chú `OUTSIDE_ESTIMATED_HOURS`. Giờ mềm không bao giờ làm lịch thành `INFEASIBLE` hay làm rơi một lượt ghé.
- Mọi giờ ở đây đều kèm `OPENING_HOURS_UNVERIFIED`, nên lượt ghé luôn ở trạng thái có điều kiện. Giờ do người dùng tự đặt không bị thay.
- `evidence.source` trong phản hồi DSS là một trong năm tên ở bảng trên.
- Bảng ước lượng: `packages/dss-core/src/hours-estimate.ts`, hiệu chỉnh theo trung vị của các giờ OpenStreetMap khớp được. Các loại hình có ít mẫu (công viên giải trí, công viên nước, sở thú, nhà hát) dựa vào phán đoán.

Đã loại vì quá sai: bảo tàng mở 24/7, công viên chỉ mở ban đêm, tổng dưới 5 giờ mỗi tuần, chợ đêm đóng cửa buổi sáng, "09:00–17:00 cả tuần" do plugin SEO tự điền, trang không nhắc tên địa điểm, trang ghi nhiều giờ khác nhau cho một ngày.

Giới hạn: không có lịch nghỉ lễ, Tết hay bảo trì; giờ theo mùa (Lăng Bác, Đại Nội Huế) đang lấy lịch mùa đông, cần đổi khoảng tháng 4. Giờ OpenStreetMap có thể cũ. Chưa ai gọi điện hay đến nơi kiểm tra. Khám phá và tìm kiếm chưa hiển thị giờ.

```
node scripts/poi/curation/hours-osm.mjs --pbf <tệp .osm.pbf>                      # dòng openstreetmap
node scripts/poi/curation/hours-web.mjs --places <ds.json> --out <web.csv>        # một trang mỗi website, theo robots.txt
node scripts/poi/curation/hours-merge.mjs <web.csv>                               # gộp vào hours.csv, nguồn tốt hơn thắng
```

`hours-web` nên chạy dưới 200 luồng cùng lúc; nhiều hơn làm nghẽn mạng và trang nào cũng báo lỗi. Sau đó chạy `build`, `load`, `verify`, `activate` như thường lệ. Mã `SAME` dùng chung giờ của bản ghi có nguồn tốt nhất. Phải áp `V012` trước khi chạy bản travel-intelligence này.

## Thời lượng ghé cho DSS (2026-12-23)

Thời lượng ghé là ước tính, không nằm trong catalogue. Bảng ở `packages/dss-core/src/duration-estimate.ts`, version `dss-duration-v2`. Giờ đã đặt, số phút người dùng nhập, số phút đã lưu và số phút riêng của địa điểm luôn được ưu tiên hơn bảng này.

v2 thêm sáu nhóm trước đây trả `NEEDS_DURATION`: thiên nhiên, hang động, thác, đường mòn, cắm trại và nơi biểu diễn. Ba nhóm lẫn nhiều loại điểm (thiên nhiên, đường mòn, nơi biểu diễn) được điều chỉnh theo tên. Lưu trú, bến xe, dịch vụ và nhóm `other` vẫn không có thời lượng tự động.

Trip kiểm version của thời lượng, nên phải triển khai Trip trước Travel.

## Sửa tọa độ các điểm bị ghim sai (2026-12-23)

Release của bước này: `cur-9a427a15-8b28c0a87444`. Bản trước: `cur-9a427a15-9c33147c0f60`.

297 mã có lý do `misplaced_pin` đã được đối chiếu với danh mục. Phần lớn là bản sao của nơi đã có mã đúng vị trí nên vẫn bị loại. 21 nơi không còn mã nào đúng được sửa tọa độ và chuyển sang `ELIGIBLE`:

| Tên trong danh mục | Khu vực | Tọa độ mới |
| --- | --- | --- |
| Bắc Bộ Phủ | 12 Ngô Quyền, Hoàn Kiếm, Hà Nội | 21.02665, 105.85527 |
| Tượng Đài Hò Kéo Pháo - Điện Biên | Mường Phăng, Điện Biên | 21.47025, 103.05968 |
| Pha Luông - Nóc nhà cao nguyên Mộc Châu | Chiềng Sơn, Mộc Châu, Sơn La | 20.67273, 104.63462 |
| Bac Son Valley | Bắc Sơn, Lạng Sơn | 21.89891, 106.33462 |
| Tiptop Halong Bay | Đảo Ti Tốp, vịnh Hạ Long, Quảng Ninh | 20.85902, 107.08091 |
| Động Thiên Cung-Hạ Long | Đảo Đầu Gỗ, vịnh Hạ Long, Quảng Ninh | 20.91268, 107.01721 |
| Vịnh Lan Hạ/Nơi đến của tự nhiên. | Cát Bà, Hải Phòng | 20.75157, 107.10428 |
| Tượng Đài Trường Chinh, Xuân Trường, Nam Định | Xuân Trường, Nam Định (Ninh Bình) | 20.29169, 106.33176 |
| Suối Nước Nóng Kênh Gà - Ninh Bình | Kênh Gà, Gia Viễn, Ninh Bình | 20.33064, 105.81508 |
| Biển Kỳ Ninh_kỳ Anh_hà Tĩnh | Kỳ Ninh, Kỳ Anh, Hà Tĩnh | 18.13072, 106.33452 |
| Làng hương Thuỷ Xuân | Huyền Trân Công Chúa, Thủy Xuân, Huế | 16.43320, 107.56270 |
| Chín Hầm Huế Viet Nam | An Tây, Huế | 16.41554, 107.60587 |
| Hồ Khe Tân | Đại Lộc, Quảng Nam (Đà Nẵng) | 15.78536, 108.00424 |
| Suối Tiên Quế Sơn Quãng Nam | Quế Sơn, Quảng Nam (Đà Nẵng) | 15.72682, 108.21488 |
| Hồ Sông Sắt, Bác Ái, Ninh Thuận | Bác Ái, Ninh Thuận (Khánh Hòa) | 11.86903, 108.95121 |
| Vực Hòm, An Lĩnh, Tuy An, Phú Yên | An Lĩnh, Tuy An, Phú Yên (Đắk Lắk) | 13.19666, 109.15088 |
| Hang Động Núi Lửa Chư B'Lưk | Nam Đà, Krông Nô, Đắk Nông (Lâm Đồng) | 12.47583, 107.94500 |
| Khu Du Lich Managui | Km 152 quốc lộ 20, Madagui, Lâm Đồng | 11.41970, 107.57800 |
| Mui Ke Ga Phan Thiet | Tân Thành, Hàm Thuận Nam, Bình Thuận (Lâm Đồng) | 10.69991, 107.99297 |
| Hồ Đá Xanh - Bà Rịa Vũng Tàu | Bà Rịa - Vũng Tàu (TP. Hồ Chí Minh) | 10.51017, 107.14736 |
| Đồi Tức Dụp | Ô Lâm, Tri Tôn, An Giang | 10.37561, 104.95670 |

- Nguồn của từng dòng nằm ở cột `source` trong `coordinates.csv`: chủ yếu là bản trích OpenStreetMap ngày 21/11/2026 có sẵn trên máy, đối chiếu thêm với Wikidata, Wikipedia, mã khác trong danh mục hoặc tên xã khi có. Chưa ai kiểm tra thực địa; `coord_verified` vẫn là `false`.
- Hồ và vịnh dùng điểm giữa vùng nước, không phải lối vào.
- Thủy cung Times City cũng hiện lại: bản ghi đúng vị trí từng bị loại vì trùng, trong khi hai bản kia cũng đã bị loại.
- Chưa sửa vì không có nguồn xác nhận: thác Ma Hao, Ma Thiên Lãnh và Suối Đá (Tây Ninh), sống lưng khủng long Mù Cang Chải, nghĩa trang Việt - Lào (Anh Sơn). Các nơi này vẫn ẩn khi khám phá.

Cách hoạt động: `build` ghi vị trí mới vào `evidence.location` của quyết định và chép danh sách ngắn vào `manifest.moved`. Tìm kiếm, bản đồ, thẻ địa điểm, chữ ký chọn điểm và gợi ý trang phục đọc danh sách này. Bảng `pois` không đổi, nên `rollback` trả lại cả tọa độ cũ. Dịch vụ travel-intelligence phải được build và khởi động lại trước khi bật release này; bản cũ của dịch vụ sẽ hiện 21 nơi này ở vị trí sai.

## Lọc nhà hàng, cà phê và lưu trú (2026-12-23)

Release của lần này: `cur-9a427a15-9c33147c0f60`. Bản trước: `cur-9a427a15-986044a23097`.

| Nhóm | Tổng | Bị loại | Còn hiện |
| --- | ---: | ---: | ---: |
| Nhà hàng | 175.512 | 31.920 | 143.592 |
| Cà phê | 144.294 | 21.007 | 123.287 |
| Lưu trú | 57.772 | 9.730 | 48.042 |

| Lý do | Số mã |
| --- | ---: |
| `weak_confidence` (dưới 0,3) | 27.996 |
| `weak_confidence_unclear_name` (dưới 0,6, tên không rõ) | 22.070 |
| `other_trade` | 7.415 |
| `business_advert` | 1.760 |
| `address_not_business` | 1.644 |
| `long_term_rental` | 1.203 |
| `duplicate_record` | 415 |
| `worship_filed_elsewhere` (từ lần trước) | 154 |

- Hai lý do về độ tin cậy có loại oan nơi có thật; đổi lại danh sách bớt mã rác. Các nơi này vẫn tìm được bằng tên.
- Còn sót: khoảng 27.000 mã được giữ có tên không nói rõ là gì. Quy tắc theo tên không phân biệt được chúng với quán thật mang tên riêng.
- Quy tắc được chỉnh qua ba lượt đọc mẫu. Người đọc là mô hình, không phải xác minh thực địa.
- Quán bar, mua sắm, dịch vụ và các nhóm khác chưa được lọc.

## Giảm nơi thờ tự còn khoảng 250 (2026-12-23)

Release của lần này: `cur-9a427a15-986044a23097`. Bản trước: `cur-9a427a15-4aab5e8f06cb`.

| | Trước | Sau |
| --- | ---: | ---: |
| `ELIGIBLE` | 2.301 | 2.112 |
| `EXCLUDED` trong nhóm du lịch | 46.080 | 46.280 |
| `EXCLUDED` ngoài nhóm du lịch | 0 | 993 |
| Mã hiện khi khám phá | 4.395 | 4.195 |
| Nơi thờ tự hiện khi khám phá, tính theo địa điểm | 437 | 252 |
| Mã được đếm theo tên hoặc danh mục như các lần trước | 566 | 367 |

- 367 mã nhiều hơn 252 địa điểm vì nhiều mã đã gộp thành một thẻ, và cách đếm theo tên bắt cả nơi không phải chỗ thờ tự (Văn Miếu, Mỹ Sơn, Phủ Chủ tịch, núi Yên Tử…). Những nơi đó được giữ.
- Chọn theo mức nổi tiếng với khách ngoài địa phương, mỗi nơi một bản ghi, có trải theo tỉnh. Nhiều nhất là TP.HCM mới (40), Hà Nội (21), Ninh Bình mới (16).
- Trong các tên thử không nhắc tới nơi thờ tự (12 tên × 2 phạm vi), số nơi thờ tự trong 10 kết quả đầu giảm từ 50 xuống 20.
- Cái giá: gõ tên trống như "Thái Hòa" không còn ra chùa cùng tên; phải gõ "chùa Thái Hòa". Ô 0,1° không còn mã nào để khám phá: 1.051 → 1.064 trong 2.088 ô.
- Không xóa bản ghi nguồn nào. Việc chọn do mô hình làm theo hiểu biết chung, chưa có người xác minh.

## Đọc hết các mã chưa có quyết định (2026-12-23)

Release của lần này: `cur-9a427a15-4aab5e8f06cb`. Bản trước: `cur-9a427a15-94dfc44bff69`.

| | Trước | Sau |
| --- | ---: | ---: |
| `ELIGIBLE` | 1.779 | 2.301 |
| `REVIEW` | 50 | 50 |
| `EXCLUDED` | 37.702 | 46.080 |
| Đã đọc, giữ lại, chưa đủ chắc để đề xuất (không có dòng quyết định) | 10.944 | 2.044 |
| Mã hiện khi khám phá | 12.773 | 4.395 |
| – trong đó là nơi thờ tự | 685 (5%) | 566 (13%) |

- 10.944 tên đã được đọc: 543 lên `ELIGIBLE`, 8.355 bị loại (6.478 không phải điểm đến, 1.656 trùng, 221 ghim lệch), 2.044 giữ nguyên để vẫn hiện sau các mã `ELIGIBLE`. Hai mã còn lại nằm trong thực thể đã gộp.
- Cầu, chợ, công viên, khu vui chơi trẻ em, sân khấu và mục "attraction" mặc định bị loại, trừ nơi có tiếng. Bãi biển, thiên nhiên, bảo tàng, phòng tranh và bãi cắm trại mặc định được giữ, trừ mã trùng, lệch hoặc rõ là không phải.
- 22 mã `ELIGIBLE` cũ bị loại bằng tay: cầu vượt, hầm đi bộ, nhà máy, tòa nhà.
- Tỷ lệ nơi thờ tự tăng vì tổng số giảm; số mã giảm 119.
- Đọc mẫu sau khi dựng: 350 mã `read_not_a_destination` của đợt này không có ca sai rõ; 70 mã `duplicate_record` có 1 ca sai nhãn (Cầu Tân Thuận 2, vẫn đáng loại). Người đọc mẫu cũng là mô hình đã duyệt.
- Cái giá: chia lưới 0,1°, 1.051 trong 2.088 ô có bản ghi không còn mã nào để khám phá (trước là 569).
- Một số nơi có thật nay chỉ còn bản ghi ghim lệch nên không hiện: thung lũng Bắc Sơn, Pha Luông, thác Ma Hao, đồi Tức Dụp, hồ Sông Sắt. Trừ thác Ma Hao, các nơi này đã được sửa ở mục "Sửa tọa độ các điểm bị ghim sai".

## Duyệt hết hàng đợi REVIEW và giảm nơi thờ tự (2026-12-23)

Release của lần này: `cur-9a427a15-94dfc44bff69`. Bản trước: `cur-9a427a15-1d525d2be819`.

| | Trước | Sau |
| --- | ---: | ---: |
| `ELIGIBLE` | 1.727 | 1.779 |
| `REVIEW` | 13.064 | 50 |
| `EXCLUDED` | 6.744 | 37.702 |
| Chưa có quyết định | 28.940 | 10.944 |
| Mã hiện khi khám phá | 43.731 | 12.773 |
| – trong đó là nơi thờ tự | 19.646 (45%) | 685 (5%) |
| Nơi thờ tự trong `ELIGIBLE` | 603 (35%) | 539 (30%) |

- Toàn bộ 13.064 tên `REVIEW` đã được đọc. 50 mã còn lại là nơi có thể đón khách nhưng chưa đủ dữ liệu, hoặc địa danh nổi tiếng bị ghim lệch.
- Nơi thờ tự nổi tiếng nhưng thiếu ảnh được giữ bằng tay. Vị trí được so giữa các bản ghi cùng tên trong snapshot; chưa đối chiếu được với nguồn bản đồ bên ngoài.
- Đọc mẫu sau khi dựng: 300 mã `worship_without_evidence` có 1 ca có thể tranh luận (chùa Thiền Tôn, Huế); 250 mã `read_not_a_destination` không có ca sai rõ. Người đọc mẫu cũng là mô hình đã duyệt, nên đây không phải kiểm tra độc lập.
- Cái giá: trong 740 ô 0,02°, số vị trí trống tăng từ 179 lên 3.403 trên 7.400. Chia lưới 0,1°, 569 trong 2.087 ô có bản ghi không còn mã nào để khám phá (trước là 7), chủ yếu ở nông thôn.
- 10.944 mã chưa có quyết định được đọc ở lần sau, xem mục trên.

## Số đo của release trước (`cur-9a427a15-1d525d2be819`, 2026-12-23)

Release `cur-9a427a15-1d525d2be819`: 1.727 `ELIGIBLE`, 13.064 `REVIEW`, 6.744 `EXCLUDED`; 283 thực thể, 722 thành viên. Bốn hàng đợi khớp báo cáo kiểm tra: 4.728 / 351 / 768 / 10, hợp lại 5.672.

Mô phỏng 10 vị trí đầu của mỗi ô có ít nhất 10 mã (cách đo của báo cáo §6.2):

| Ô lưới | Số ô | Vị trí bị gắn cờ từ khóa | Ô có cờ | Cặp cùng địa điểm | Cặp gần, tên giống | Vị trí có ảnh | Vị trí trống |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0,02° | 740 | 747 → 25 | 348 → 25 | 102 → 0 | 56 → 7 | 340 → 732 | 0 → 179 |
| 0,05° | 872 | 334 → 9 | 215 → 7 | 131 → 0 | 51 → 4 | 342 → 743 | 0 → 65 |
| 0,10° | 713 | 170 → 5 | 121 → 5 | 96 → 0 | 31 → 2 | 271 → 702 | 0 → 29 |

"Cặp gần, tên giống" không tính các cặp đã kết luận `KEEP_SEPARATE`. Sáu khung thành phố không còn vị trí bị gắn cờ (trước đó Hạ Long và Hải Phòng mỗi nơi 2).

Đọc mẫu ngẫu nhiên:

| Mẫu | Seed | Kết quả |
| --- | --- | --- |
| 200 `EXCLUDED` | `round-1` | 1 sai rõ (Lưu Xá), 1 chưa chắc; đã sửa quy tắc |
| 300 `EXCLUDED` | `round-2`, sau khi sửa | 0 sai rõ, 1 chưa chắc (Khu Đô Thị Xanh EcoPark) |
| 130 `REVIEW` | `round-1` | 2 tên có thể là điểm đến thật |
| 150 `REVIEW` | `round-2` | 4 tên có thể là điểm đến thật (2,7%), vẫn hiển thị ở cuối; Trăm Trứng đã sửa tay |

Giữa hai vòng, việc đọc thêm các nhóm từ dễ nhầm còn phát hiện Nhà của Pao, Sky Wheel Nha Trang và một số xưởng trải nghiệm bị loại nhầm; đã sửa trước vòng 2. Lần đọc lại độc lập của phiên hợp nhất (150 mã ngẫu nhiên và 130 mã có từ chỉ điểm đến) tìm thêm một ca đáng ngờ, `Den Lang Ong Hoang Muoi…` ở Nghệ An, đã chuyển sang `REVIEW`.

## Giới hạn

- Đây là lần duyệt của mô hình trên tên, metadata và ảnh, **chưa phải nghiệm thu §10** của báo cáo kiểm tra. Nghiệm thu cần người duyệt độc lập. Với 0 lỗi trên 300, cận trên 95% của tỷ lệ sai vẫn khoảng 1%.
- `REVIEW` là hàng đợi, không phải kết luận. Snapshot mới có thể sinh thêm mã vào đây.
- Ghim đặt sai vị trí bị loại khi đã có bản ghi khác đúng chỗ, hoặc khi chưa có nguồn để sửa (`misplaced_pin`); nơi đã có nguồn được sửa ở `coordinates.csv`. Mã dồn chung một tọa độ cũng ở `REVIEW` dù có ảnh.
- Độ phủ dữ liệu của snapshot trên 50.475 mã, đo ở release đầu: thời lượng 49, tên khác 29, tọa độ đã xác minh 49, giờ mở cửa 0, ảnh 1.613. Thời lượng, tên khác và tọa độ xác minh của snapshot đều chỉ có ở Đà Nẵng. Giờ và thời lượng cho các mã còn lại nằm ở lớp riêng, xem hai mục "cho DSS" ở trên; phần lớn là ước lượng.
