# Trip planner: thiết kế và hợp đồng

Nhánh `feat/dss-trip-planner` (backend và web). Chủ dự án giao ngày 27/12/2026: đưa DSS từ "sắp thứ tự trong một ngày" thành "gợi ý lịch cả chuyến", trọng tâm Đà Nẵng, sau đó năm vùng còn lại (01, 22, 31, 46, 79). Chưa phát hành production.

## Quyết định của chủ dự án (27/12/2026)

- Cả nhóm đã duyệt POI. Mọi địa điểm chuyển từ "chưa xác minh" sang đã duyệt, chấp nhận sai sót nếu có.
- Được dùng hiểu biết thực tế để bổ sung giờ mở cửa, thời lượng, tọa độ và giờ đẹp. Điều này thay quy tắc "không bịa giờ/tọa độ" trong `AGENTS.md` cho dữ liệu của đợt này. Cột `source` luôn ghi đúng nguồn (URL hoặc "hiểu biết chung"), không ghi là khảo sát thực địa.

## Luồng

1. Web gửi `POST /api/v1/trips/{id}/recommendations/route-order` với `auto` thay cho `days` (kiểu `AutoRouteRequest`). Yêu cầu có `days` vẫn chạy như cũ.
2. Trip đọc kế hoạch một lần, dựng tập điểm cần xếp, gọi RPC `RecommendRouteOrder` với `request_json = {kind:'ASSIGN_DAYS', ...}`. Travel trả `{scope: RouteOrderRequest, summary...}`: mỗi điểm thuộc ngày nào, khung giờ, thời lượng, mỏ neo.
3. Trip chạy tiếp luồng preview sẵn có với `scope` đó. Kiểm định, TTL, phiên bản, idempotency, Apply không đổi. `proposal.scope` lưu yêu cầu đã dựng xong.
4. Kết quả là đề xuất route-order bình thường, thêm: `summary` (`PlanSummary`), `day_results[].breaks` (`PlannedBreak[]`), `day_results[].outcomes[].explanation` (`VisitExplanation`).
5. `POST /api/v1/recommendations/{id}/undo` trả lịch về trước khi áp dụng, chỉ khi `plan_version` chưa đổi kể từ lần áp dụng; nếu đã đổi trả `409 STATE_CONFLICT`. Không thêm migration ở Trip: dùng `proposal.snapshot` và `apply_outcome` đã lưu.

### ASSIGN_DAYS

```
request_json: { kind:'ASSIGN_DAYS', travel_mode, pace, meal_breaks, base_location_id,
  days:[{ date, window:{starts_at,ends_at} }],
  pool:[ {selected_location_id, occurrence_key} | {activity_id} ],   // chưa có ngày, xếp được vào ngày bất kỳ
  fixed_day:[ {activity_id, date, movable} ] }                       // đã có ngày, giữ ngày
snapshot_json: như hiện tại, candidates rỗng
result_json: { scope: RouteOrderRequest, unassigned:[{selected_location_id?|activity_id?, reason}] }
```

## Yêu cầu chất lượng của lịch

Lịch phải giống lịch một người rành địa phương sẽ xếp:

1. **Chia ngày theo khu.** Điểm gần nhau đi cùng ngày. Điểm cần cả ngày (Bà Nà, đảo) đứng riêng một ngày, chỉ kèm điểm buổi tối.
2. **Giờ mở cửa.** Không xếp vào giờ hay ngày đóng cửa. Giờ do nhóm duyệt là ràng buộc cứng khi nguồn là `website`, `openstreetmap`, `team`; giờ ước lượng theo loại hình vẫn chỉ là ưu tiên.
3. **Đúng lúc đẹp.** `preferred` được ưu tiên: biển sáng sớm hoặc chiều muộn, chợ đêm buổi tối, Cầu Rồng phun lửa tối cuối tuần.
4. **Bữa ăn.** Quán ăn rơi vào giờ ăn. Không có quán nào vào bữa trưa thì chừa 60 phút trong 11:00–13:30. Không hai bữa liền nhau.
5. **Thở được.** Đệm tối thiểu 10 phút giữa hai điểm khác chỗ, giờ bắt đầu tròn 5 phút. Nhịp: thư thả ≈ 3–4 điểm, vừa phải ≈ 4–6, kín ≈ 6–8 mỗi ngày.
6. **Không để trống vô lý.** Khoảng chờ trên 90 phút chỉ chấp nhận khi không có cách nào khác.
7. **Bỏ đúng điểm.** Khi quá tải, bỏ điểm `priority` thấp trước, không bỏ điểm nổi tiếng vì nó tốn giờ.
8. **Không sập vì một điểm.** Điểm không có đường tới, hoạt động khoá giờ mà thiếu địa điểm, hoặc lịch cũ đang có lỗi không được làm hỏng các điểm còn lại. Lý do phải gắn đúng điểm gây ra.

Điểm số cụ thể do engine quyết định và được ghi trong mã. Kết quả phải tất định với cùng đầu vào.

## Hồ sơ địa điểm

Mỗi vùng một tệp `data/poi/curation/planning/<mã tỉnh>.csv`, một dòng cho mỗi địa điểm:

| Cột | Nghĩa |
|---|---|
| `wolfari_key`, `catalogue_name`, `province_code` | Khóa và tên trong kho, phải khớp |
| `area` | Khu để gom ngày, ví dụ `Hội An`, `Sơn Trà`, `Trung tâm Đà Nẵng`, `Bà Nà` |
| `priority` | 1–5, 5 là phải đến |
| `duration_min` | Thời gian ghé thật, tính cả đi bộ trong khu |
| `hours` | Cú pháp như `hours.csv` (`Mo-Su 08:00-17:00`, `Tu-Su 08:00-11:30,13:30-17:00`, `24/7`). Ngày không liệt kê là đóng cửa |
| `preferred` | `HH:mm-HH:mm` cách nhau bằng `;`, có thể kèm ngày: `Fr-Su 20:30-21:30` |
| `season` | Cột tùy chọn: các tháng nên đi, ví dụ `3-9` hoặc `10-12;1-3`. Trống là quanh năm |
| `meals` | `BREAKFAST`, `LUNCH`, `DINNER`, `SNACK`, cách nhau bằng `|` |
| `indoor` | `true`, `false` hoặc trống |
| `latitude`, `longitude` | Điểm xe tới được (cổng, bãi xe, bến). Trống là giữ ghim cũ |
| `ticket_vnd_min`, `ticket_vnd_max` | Giá vé người lớn, `0` là miễn phí, trống là chưa rõ |
| `same_as` | Khóa các bản ghi trùng, cách nhau bằng `|`. Chúng nhận cùng hồ sơ và ẩn khỏi danh sách gợi ý |
| `tip` | Một câu ngắn cho người đi, tối đa 90 ký tự |
| `source`, `decided_by` | URL hoặc `hiểu biết chung`; `team:2026-12-27` |

Pipeline `scripts/poi/curation` đọc các tệp này vào bảng `poi_planning` (migration Travel `V014`) cùng release. Khi có trong hồ sơ, `hours` và tọa độ ở đây thắng `hours.csv` và `coordinates.csv`, nguồn giờ là `team`. Release ghi `approval` do chủ dự án xác nhận; địa điểm thuộc release đã duyệt không còn mang ghi chú "chưa xác minh".

`GET /api/v1/trips/{tripId}/places/highlights?province_code=48&limit=12` trả các điểm nổi bật của vùng theo `priority`, cùng dạng phần tử với `places/search` (có `selection_token`), thêm `tip`, `area`, `priority`, `typical_duration_min`. Thêm `from`, `to` để bỏ nơi trái mùa, `exclude` để bỏ điểm đã lưu, `category` để lấy một nhóm. Web dùng để gợi ý thêm điểm khi người dùng mới lưu ít nơi.

## Phân quyền tệp

| Phần | Đường dẫn |
|---|---|
| Engine | `packages/dss-core/src`, `apps/travel-intelligence-service/src/dss/`, `dss-route*.ts`, `scripts/dss/verification` |
| Trip và Gateway | `apps/trip-workspace-service/src/planning`, proto Trip, `apps/api-gateway/src/recommendation-proxy*`, `docs/api/travel-dss.openapi.json`, `docs/api/recommendations.openapi.json` |
| Pipeline dữ liệu | `scripts/poi`, `apps/travel-intelligence-service/migrations`, `dss-catalog*.ts`, `poi-catalog*.ts`, `places*.ts`, proto Travel, gateway places, `docs/api/places.openapi.json` |
| Dữ liệu Đà Nẵng | `data/poi/curation/planning/48.csv` |
| Dữ liệu năm vùng | `data/poi/curation/planning/{01,22,31,46,79}.csv` |
| Web | `Wolfari-web-new/src/features/plan/dss` và điểm mở ở trang lịch trình |
