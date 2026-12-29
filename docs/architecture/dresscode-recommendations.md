# Dresscode: kiến trúc, quy tắc và tích hợp

Ngày đối chiếu: 07/12/2026. Tài liệu này ghi lại cách mở rộng backend theo báo cáo
`Bao_cao_Wolfari_Dresscode_hoan_chinh.docx` ở thư mục workspace cha, đồng thời giữ
ranh giới của backend hiện có. Báo cáo là yêu cầu sản phẩm và phương pháp đề xuất;
các trọng số, màu khởi tạo và điểm xếp hạng chưa phải kết quả thực nghiệm.

## 1. Kiến trúc cần giữ

Wolfari là pnpm monorepo NestJS. Gateway cung cấp REST/BFF và không sở hữu database.
Identity, Trip, Travel, Finance và Automation sở hữu database riêng; không có FK,
JOIN hoặc transaction xuyên database. Export Worker không sở hữu database nghiệp vụ.
Các quy ước nền nằm ở [repository-bootstrap.md](repository-bootstrap.md),
[contracts.md](contracts.md) và [database/README.md](../database/README.md).

Trip sở hữu lịch trình, membership, quyền Plan Editor, optimistic version, receipt,
audit và outbox. Travel sở hữu POI, dữ liệu provider, thư viện màu, bằng chứng và
phương pháp tính điểm. Automation sở hữu inbox thông báo và trạng thái gửi.
Gateway xác thực phiên qua Identity rồi truyền actor và correlation UUID tới
service; quyền cuối cùng luôn được kiểm tra trong service sở hữu dữ liệu.

Lệnh thay đổi Trip khóa theo operation UUID và Trip, đọc lại quyền hiện tại rồi
kiểm tra receipt. Cùng key/cùng payload trả lại kết quả đã lưu; cùng key/khác payload
bị từ chối. Mutation, tăng revision, audit, outbox và receipt thuộc cùng transaction.
Không giữ transaction mở trong lúc gọi Weather, Travel hoặc Identity.

Backend đã có `planning/dress-code.service.ts` cho dress code thủ công TRIP/DAY/ACTIVITY,
ảnh tham chiếu riêng tư và DSS packing/dress-code đơn giản qua preview/apply. Luồng mới
bổ sung phương án màu, SESSION, bình chọn và quyết định có lịch sử. Các API
`/dress-codes` và `/recommendations` hiện hữu vẫn có ý nghĩa riêng. Khi chốt, luồng mới
đồng bộ TRIP/DAY/ACTIVITY vào dress code của Plan để client cũ và xuất kế hoạch có thể
đọc. SESSION hiện được trả đầy đủ qua API workflow mới; Plan/PDF cũ chưa biểu diễn
phạm vi này. Web/Mobile cần dùng API mới cho cả bốn scope.

## 2. Phân công trong mã nguồn

| Phần                      | Đường dẫn                                                           | Trách nhiệm                                                                   |
| ------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| REST                      | `apps/api-gateway/src/dresscode-proxy.ts`                           | Route, session/CSRF, whitelist body, key chống lặp, ánh xạ RPC                |
| Trip workflow             | `apps/trip-workspace-service/src/dresscode/`                        | Scope, proposal, poll, electorate, vote, decision, receipt, research feedback |
| Đồng bộ lịch trình        | `dresscode/synchronization.ts`                                      | Vô hiệu snapshot gợi ý; dừng scope ACTIVITY bị xóa, giữ lịch sử               |
| Trip notification context | `apps/trip-workspace-service/src/dresscode-notification-context.ts` | Projection chỉ cho Automation, dựa trên audit và membership hiện tại          |
| Travel ranking            | `apps/travel-intelligence-service/src/dresscode/`                   | Palette, nguồn, D/W, thời lượng, tổng hợp ngày, review Bradley–Terry          |
| Automation                | `apps/automation-service/src/dresscode-notification/`               | Consumer riêng, context/eligibility recheck, inbox và thông báo bền vững      |
| Contract                  | `packages/contracts/proto/`, `catalog/`                             | RPC, caller, deadline và mã sinh                                              |

Trip V009 thêm các bảng `dresscode_proposals`, `dresscode_options`,
`dresscode_polls`, `dresscode_poll_electorate`, `dresscode_votes`,
`dresscode_decisions`, `dresscode_audit`, `dresscode_recommendations`,
`dresscode_pairwise_challenges`, `dresscode_pairwise_feedback`.
Travel V009 thêm palette, nguồn, context/weather evidence và scoring model.
Không sửa migration đã áp dụng; forward migration phải được đăng ký checksum và readiness.
Automation dùng lại `inbox_events`, `notifications` và `notification_deliveries`.

## 3. Đối chiếu quy tắc từ báo cáo

| Yêu cầu báo cáo                  | Thiết kế backend                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| ACTIVITY, SESSION, DAY, TRIP     | Scope canonical; ngày theo timezone Trip; SESSION là MORNING trước 12h, AFTERNOON từ 12h đến trước 18h, EVENING từ 18h |
| Scope chồng lấn                  | Kết quả hiệu lực ưu tiên ACTIVITY > SESSION > DAY > TRIP; proposal đang bình chọn không thay thế quyết định đã chốt    |
| Màu chung và lựa chọn thay thế   | Gợi ý một màu chính, tối đa hai màu thay thế độc lập; không mô tả thành outfit được mô hình đánh giá                   |
| Nhập tay nhiều màu/ảnh/hướng dẫn | Một proposal có các option, mỗi option có 1–8 màu HEX và hướng dẫn; ảnh qua dịch vụ upload riêng tư hiện có            |
| Nháp, bình chọn, đóng, chốt      | DRAFT → VOTING → CLOSED → CONFIRMED; có thể chốt DRAFT trực tiếp                                                       |
| Nội dung khóa khi mở poll        | Trigger khóa option khi proposal không còn DRAFT; sửa bản chốt tạo proposal thay thế                                   |
| Cử tri chụp khi mở               | Electorate theo `trip_members.id`; người vào sau không được bỏ phiếu poll cũ; người rời nhóm không được tính phiếu     |
| Một phiếu được đổi trước hạn     | Unique poll/member; kiểm tra deadline và membership lúc ghi; bỏ phiếu không tự chốt                                    |
| Hòa hoặc không có phiếu          | Trả tally và các winner; editor chọn rõ option khi chốt; không tạo quyết định tự động                                  |
| Chốt đồng thời                   | Trip lock, expected plan/scope revision và partial unique active decision theo trip/scope                              |
| Thay đổi lịch                    | Snapshot gợi ý bị vô hiệu; scope và dữ liệu provider tính từ lịch hiện tại; bản chốt giữ nguyên và có cảnh báo xem lại |
| Xóa hoạt động                    | Dừng decision ACTIVITY, hủy poll/proposal riêng, giữ audit; DAY/SESSION/TRIP không tự bị hủy                           |
| Phản hồi nghiên cứu              | Challenge do server tạo, xáo vị trí, lưu context/model tại lúc gợi ý; tách hoàn toàn với vote trong Trip               |

Activity ID trong lịch sử workflow là tham chiếu logic có chủ đích, không cascade-delete
theo activity. Scope ACTIVITY đi theo hoạt động khi đổi giờ/ngày. Scope DAY/SESSION giữ
ngày/buổi đã chọn, còn danh sách hoạt động thuộc scope được xác định lại từ lịch hiện tại.
Hoạt động không có giờ không được tự gán vào buổi.

## 4. Dữ liệu đầu vào và tính điểm

Client gửi scope; Trip đọc hoạt động, thời gian, địa điểm và provider identity từ database.
Không nhận danh sách weather/category tùy ý từ REST. Travel đối chiếu POI WOLFARI của
snapshot đang active để xác định category và indoor/outdoor. Trường hợp chưa biết môi
trường được giữ UNKNOWN; không tự coi là ngoài trời hoặc trời nắng.

Travel lấy Weather qua dịch vụ cache hiện có, tối đa 8 điểm, các điểm lân cận chia sẻ
forecast. Chỉ dùng forecast còn mới, đúng ngày, không mock/stale. Indoor không bật W.
Daily weather chưa có đo mây/sương/tuyết nên không suy diễn các điều kiện đó từ nhiệt độ.
Các ngưỡng kỹ thuật được trả trong `weather_policy`, không được gọi là ngưỡng khoa học.

Bộ khởi tạo có 35 category theo báo cáo. Mỗi màu tách nguồn khuyến nghị khỏi nguồn HEX.
Nguồn chưa kiểm toán có `needs_review`, `reviewed_at: null`; URL chưa được báo cáo cung
cấp không được bịa thành đường dẫn đã xác minh. `retired` không tham gia tính điểm.
Response công khai provenance, missing data và cảnh báo về nguồn chưa review.

Với bằng chứng T/G/D, E lần lượt là 1; 0,75; 0,45. Màu chính có P=1, màu thay thế
P=0,85. `D = 0,5 + 0,5 × E × P`; chưa có bằng chứng nhận 0,5 và
`evidence_found=false`. Chỉ lấy bản ghi bằng chứng tốt nhất, không cộng điểm theo số
bài viết. Weather áp dụng cùng nguyên tắc, có trạng thái khả dụng thống nhất trong
một activity.

Model AHP khởi tạo là βD=2/3 và βW=1/3. Khi W không khả dụng, chuẩn hóa để D=1.
`score_index` là chỉ số xếp hạng thử nghiệm, không phải phần trăm phù hợp. `coverage`
là tổng trọng số phạm vi có bằng chứng, không phải độ chính xác hay xác suất.

Các ứng viên là hợp palette của các category và màu trung tính dự phòng, khử trùng
bằng color ID. Điều kiện bắt buộc được xử lý trước xếp hạng. Editor muốn thêm điều
kiện phải chủ động xác nhận và cung cấp provenance HTTPS; đây là xác nhận của editor,
không phải hệ thống tự kiểm chứng nội quy tại địa điểm. Yêu cầu trang phục cụ thể
không được giả vờ giải quyết bằng ô màu; trả trạng thái cần giải quyết thủ công.
Quyết định phải giữ/kiểm tra các ràng buộc gắn với recommendation.

SESSION/DAY tổng hợp theo thời lượng. Mọi thời lượng thiếu thì chia đều; thiếu một
phần dùng mặc định 60 phút có cảnh báo. Thời gian nghỉ/chờ/di chuyển/lưu trú thụ động
không tham gia. TRIP tính điểm từng ngày trước, rồi chia đều trọng số giữa các ngày có
hoạt động. Tie-break theo điểm, coverage và color ID để kết quả tái lập.

## 5. API để Web/Mobile tích hợp

Tất cả đường dẫn dưới đây dùng prefix `/api/v1`. Response theo envelope
`{ data, meta: { correlation_id } }`. Mọi POST/PATCH/PUT cần `Idempotency-Key` UUID và
cơ chế session/CSRF chung. Chỉ `GET` là đọc. Version xung đột trả lỗi 409 theo quy ước Trip.

| Method | Đường dẫn                                          | Quyền / nội dung chính                                                                         |
| ------ | -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/trips/{tripId}/dresscode`                        | Member; phương án, poll/tally, quyết định, lịch sử, hiệu lực theo activity                     |
| POST   | `/trips/{tripId}/dresscode/recommendations`        | Member; `scope_type`, `target_id` hoặc `plan_date`/`session`; constraints chỉ editor           |
| POST   | `/trips/{tripId}/dresscode/proposals`              | Editor; scope, title, options, instruction, optional recommendation/ảnh, expected_plan_version |
| PATCH  | `/trips/{tripId}/dresscode/proposals/{proposalId}` | Editor; expected_version và expected_plan_version; bản chốt tạo replacement                    |
| POST   | `/trips/{tripId}/dresscode/polls`                  | Editor; proposal_id, closes_at, expected_plan_version                                          |
| PUT    | `/trips/{tripId}/dresscode/polls/{pollId}/vote`    | Member thuộc electorate còn hiện hành; option_id                                               |
| POST   | `/trips/{tripId}/dresscode/polls/{pollId}/close`   | Editor; expected_plan_version                                                                  |
| POST   | `/trips/{tripId}/dresscode/decisions`              | Editor; proposal_id, option_id, expected_plan_version, expected_scope_version                  |
| POST   | `/trips/{tripId}/dresscode/feedback/challenges`    | Member; recommendation_id còn hiệu lực; trả hai lựa chọn theo display order                    |
| POST   | `/dresscode/feedback/pairwise`                     | Member; trip_id, challenge_id, chosen_color_id                                                 |

Ví dụ scope: ACTIVITY dùng `target_id` UUID; DAY dùng `plan_date: "2026-12-12"`;
SESSION dùng cùng ngày và `session: "MORNING"`; TRIP không có target/date/session.
Option chứa `label`, `colors: [{name_vi, hex, id?}]`, optional `instruction`.
`reference_image_id` lấy từ upload ảnh dress code hiện có. Khóa object/bucket không
được xuất ra response; ảnh được đọc qua route xác thực scope proposal.

`ExecuteDresscode` chỉ cho ApiGateway. `RankDresscode` chỉ cho Trip.
`GetDresscodeNotificationContext` chỉ cho Automation và không có REST route.
Các payload workflow có JSON envelope nhưng action và field đều được whitelist,
scope/UUID/version/HEX được kiểm tra lại trong service.

## 6. Thông báo thực sự được xử lý

Chỉ thêm `PlanUpdated` vào outbox không đủ tạo thông báo: binding general trước đó
không có consumer thực thi nghiệp vụ này. Consumer mới sở hữu queue riêng
`wolfari.automation.dresscode-notifications.v1`, chỉ nhận `PlanUpdated`.
Catalog topology chuyển binding đó khỏi general queue; không nhận chung queue
Finance, lời mời hay Price Watch.

Trip ghi `plan_version` trong `dresscode_audit`. Automation lấy context từ Trip cho
đúng phiên bản sự kiện. Các action `POLL_OPENED`, `DECISION_CONFIRMED`,
`ACTIVITY_CANCELLED`, `CONTEXT_CHANGED` được ánh xạ thành thông báo có nội dung chung.
Không gửi hướng dẫn lịch sử đã bị supersede như quyết định mới; context change chỉ
báo cho proposal đang có quyết định hiệu lực. Poll chỉ thông báo cử tri hợp lệ khi
poll còn mở và chưa hết hạn.

Trip chỉ trả member đang tham gia và đã gia nhập trước thời điểm audit; Trip đã xóa
hoặc lưu trữ không tạo thông báo mới. Automation đối chiếu account eligibility qua
Identity, đọc lại context sau đó và lấy giao các recipient hợp lệ. Sau cùng,
inbox marker và các notification AVAILABLE commit trong cùng transaction Automation.
Dedupe ổn định theo audit source và user ngăn lặp khi retry/replay.

Context cũng trả danh sách audit source đã hết hiệu lực. Trong cùng transaction,
Automation hủy thông báo cũ chưa đọc; thông báo đã đọc và lịch sử workflow được giữ.
Trước mỗi push, `sourceAllowed` kiểm tra lại source và recipient trên Trip: decision
phải còn chính xác là bản active, poll phải còn mở và trước deadline, member phải
còn quyền. Kiểm tra này vẫn hoạt động khi poll hết hạn bằng thời gian hoặc được
đóng lười qua GET, không cần chờ một sự kiện đóng riêng.

Consumer chỉ ACK sau commit; lỗi tạm thời đi retry 10 giây, 30 giây, 2 phút, 5 phút,
15 phút. Event sai hoặc retry cạn đi DLQ. Retry/DLQ dùng persistent, mandatory và
publisher confirm; chưa xác nhận chuyển queue thì giữ nguyên message chưa ACK.
Consumer mặc định bật khi chạy local. Đặt `AUTOMATION_DRESSCODE_NOTIFICATION_ENABLED=false` để tắt.
Profile `single-host-trial` tắt consumer vì kết nối gRPC của consumer chưa hỗ trợ TLS cho production.

Inbox hiện có sẽ hiển thị các loại `DRESSCODE_*`. Push worker hiện có tự nhận
notification AVAILABLE trong group PLAN, tôn trọng preference và kiểm tra lại membership
trước gửi. Push vẫn cần các cấu hình Expo/native hiện có; thông báo inbox thành công
không chứng minh thiết bị đã nhận push. Không bổ sung email dresscode trong đợt này.

Khi nâng cấp broker đang có dữ liệu: tạo/bind queue dedicated trước, xác nhận consumer
đã kết nối rồi mới mở tính năng ghi dresscode. Sau đó operator bỏ binding PlanUpdated
cũ của `wolfari.automation.v1`; sửa catalog không tự xóa binding đã có trên RabbitMQ.
Không purge queue general vì có thể chứa AccountStatusChanged/AccountEmailRequested.
Các message PlanUpdated lịch sử trong queue cũ cần được kiểm tra và xử lý riêng;
không giả định backlog tự chuyển sang queue mới.

## 7. Phản hồi và model

Phiếu bình chọn chỉ quyết định phương án nhóm, không dùng làm nhãn phù hợp thẩm mỹ.
Challenge so sánh do server chọn từ recommendation snapshot, xáo trái/phải, giới hạn
thời gian và ràng buộc người tham gia bằng HMAC pseudonym. Không cho client tự gửi
feature, trọng số hoặc model version để ghi đè dữ liệu nghiên cứu.

Review Bradley–Terry là bước offline tạo model candidate. Gate khởi tạo: mỗi 30 ngày,
ít nhất 200 so sánh hợp lệ, đa dạng category/weather/environment, chia nhóm theo
participant và Trip để tránh rò rỉ, kiểm tương quan feature, so log-loss trên nhóm
validation độc lập với AHP và model hiện hành. Candidate phải được phê duyệt riêng,
không tự đổi β ngay sau vote/feedback. Các ngưỡng này là chính sách thử nghiệm của Wolfari.
Không tuyên bố đã có kết quả khảo sát hoặc ưu thế thực nghiệm khi mới có dữ liệu seed.

## 8. Đề xuất cho Web/Mobile, không sửa trong đợt backend

- Thêm tab Dresscode và hiển thị bản hiệu lực, phạm vi, bản đang bình chọn và lịch sử.
  Dùng kết quả hiệu lực từ backend để tránh tự áp dụng scope sai ở hai client.
- Hiển thị màu chính và tối đa hai lựa chọn thay thế riêng; gắn nhãn chỉ số xếp hạng,
  coverage, thiếu dữ liệu và nguồn cần review. Không hiển thị “92% phù hợp”.
- Form editor hỗ trợ bốn scope, nhiều option, ảnh và instruction; giữ Idempotency-Key
  khi retry cùng request, tạo key mới khi thay payload. Khi 409, tải lại Plan/version.
- Poll hiển thị deadline theo timezone Trip, quyền electorate và một lựa chọn có thể
  đổi. Hòa yêu cầu editor chọn option; poll không có phiếu không cho chốt, có thể tạo
  phương án nháp mới để nhóm thống nhất trực tiếp.
- Hiển thị replacement đang chờ độc lập với bản chốt cũ; cảnh báo thay lịch không
  tự biến thành thay đổi màu đã quyết định.
- Mở notification DRESSCODE_* tới tab Dresscode, sau đó tải dữ liệu theo quyền hiện tại;
  không coi source_id audit là proposal ID.
- Giao diện pairwise cần ẩn điểm/model/nguồn khi đánh giá, giữ đúng thứ tự server trả,
  diễn đạt là mức phù hợp bối cảnh. Tách rõ khỏi poll sở thích hoặc quần áo sẵn có.
- Chỉ bật push sau nghiệm thu tài khoản, thiết bị và cấu hình native; inbox vẫn là
  nơi kiểm tra thông báo bền vững.

## 9. Kiểm chứng và vận hành

Kết quả thực tế và giới hạn được ghi trong [nghiệm thu backend](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/architecture/dresscode-validation.md).

Migration riêng của tính năng:

```sh
corepack pnpm db:migrate --service travel
corepack pnpm db:migrate --service trip
corepack pnpm dresscode:test
```

`dresscode:test` tự tạo PostgreSQL/RabbitMQ/MinIO và tài khoản cô lập; không sửa dữ
liệu development. Chỉ chạy migration thực trên môi trường đích khi triển khai.
Các service cần dùng cùng bản contracts mới trước khi bật luồng ghi.

Review mô hình dùng cấu hình app Travel/Trip hiện có và chạy sau build:

```sh
corepack pnpm dresscode:model review --operator "reviewer"
corepack pnpm dresscode:model approve --model "<candidate-version>" --operator "reviewer"
corepack pnpm dresscode:model approve --model "<candidate-version>" --operator "reviewer" --activate
```

Lệnh review chỉ lưu candidate khi qua các gate dữ liệu/validation. Approve không
tự kích hoạt; `--activate` là quyết định riêng có audit. Lên lịch chạy review mỗi
30 ngày bằng scheduler vận hành; CLI cũng từ chối chu kỳ chưa đến hạn. Không thêm
worker tự đổi trọng số khi chưa có dữ liệu và phê duyệt theo báo cáo.

Poll được đóng khi đọc/ghi workflow sau hạn; mọi phiếu sau deadline luôn bị từ chối
dù chưa có request kích hoạt cập nhật trạng thái. Deadline cũng được kiểm tra lại
trước push. Thông báo đã đọc vẫn là lịch sử, không phải chỉ dẫn hiệu lực hiện tại.

Snapshot nghiên cứu bỏ tiêu đề, tọa độ, provider identity, ID hoạt động và ngày giờ
cụ thể; giữ alias, nhóm ngày, category, môi trường, provenance thời tiết và D/W.
Khóa HMAC phải được giữ ổn định nếu muốn phân nhóm participant giữa các đợt đánh giá.

Các test cùng vị trí mã nguồn bao phủ công thức, scope, workflow, membership, poll,
idempotency, context notification, eligibility, dedupe và ACK/retry/DLQ.
Harness tích hợp phải dùng PostgreSQL/RabbitMQ cô lập; không dùng test phá lỗi trên
database người dùng. Build trước test vì workspace package được import từ `dist`.

Các gate repository: `pnpm build`, `pnpm lint`, `pnpm test`,
`pnpm contracts:lint`, `pnpm contracts:check`, `pnpm contracts:rest`.
Migration, test unit, integration local, provider thật và thiết bị push là các
gate riêng. Kết quả nghiệm thu và commit cụ thể được ghi khi hoàn tất; không suy ra
trạng thái production từ sự có mặt của contract hoặc mã nguồn.

## 10. Preview lưu ý trang phục v2.1

`POST /api/v1/trips/{tripId}/dresscode/clothing-notices/preview` nhận scope hiện có
`ACTIVITY|SESSION|DAY|TRIP`. ACTIVITY dùng `target_id`; các scope còn lại có thể
truyền `activity_ids` để chọn tập con hoặc bỏ danh sách để lấy toàn bộ scope.
Tối đa 200 mục, không cắt âm thầm. ID luôn là `activities.id`, không phải ID POI
hoặc `selected_locations.id`. API xác thực Bearer, không cần `Idempotency-Key`,
trả HTTP 200 và envelope/no-store hiện có.

Trip xử lý action `PREVIEW_CLOTHING_NOTICES` qua `ExecuteDresscode`, kiểm tra
membership/scope trong snapshot chỉ đọc rồi đóng transaction trước khi gọi
`TravelService.EvaluateClothingNotices`. RPC này chỉ cho caller Trip và có deadline
20 giây. Trước khi trả, Trip kiểm tra lại membership và `plan_version`; lịch trình
đã đổi trả `VERSION_CONFLICT`. Preview không gọi LIST hoặc RECOMMEND: LIST có thể
đóng poll hết hạn, còn RECOMMEND lưu recommendation và receipt.

Engine Travel dùng bộ JSON v2.1 riêng gồm 35 category, 21 quy tắc cơ sở và 3 quy
tắc kết hợp. Category lấy từ địa điểm đã lưu hoặc POI active khớp identity/tọa độ,
không suy từ `activity_type`, tiêu đề hoặc cờ hành vi. Chỉ `temple` sinh lời khuyên
trực tiếp; các category khác dùng câu điều kiện. `A13_WALK`, `A14_SWIM_VIS`,
`X01_CAVE_TREK`, `X03_HEAT_UV_INSECT`, `X05_HEAT_INSECT` không được kích hoạt lại.
Không xóa hoặc sửa dữ liệu lịch sử để loại các mã này.

Weather hiện chỉ cung cấp DAILY: UV tùy chọn và xác suất mưa là đầu vào đủ để
kích hoạt `W01_UV`/`W03_RAIN`, kèm `weather_scope=DAY` và câu khuyên trong ngày.
Không dùng nhiệt độ không khí thay cho nhiệt độ cảm nhận. Các rule thiếu trường
dữ liệu, `W07_WET_COLD` và ba composite đều bất hoạt với nguồn DAILY hiện tại.
HOURLY chỉ được dùng khi có bằng chứng đúng interval/vị trí/khung ghé, không ghép
các cực trị khác giờ. Các predicate đó được kiểm thử bằng fixture, không mở rộng
các trường provider trong đợt tích hợp này.

Chỉ xét Weather cho OUTDOOR hoặc bằng chứng curated ngoài trời được chấp nhận;
INDOOR luôn bỏ Weather, MIXED/UNKNOWN không được mặc định thành OUTDOOR.
`indoor=false` tường minh từ POI golden khớp identity/tọa độ là giả định tin cậy
curated của phiên bản này; `coord_verified` riêng lẻ không chứng minh môi trường.
Forecast phải đúng ngày, không mock/stale và không quá 3 giờ. Provider hiện dùng
`Asia/Ho_Chi_Minh`; Trip khác timezone bỏ Weather thay vì tự đổi nhãn ngày.
Tối đa 8 điểm chuẩn hóa/request, 4 lookup đồng thời; điểm vượt ngân sách hoặc
provider lỗi vẫn giữ kết quả category cùng warnings.

Response có `rule_version`, `plan_version`, `scope`, `by_activity`,
`shared_notices`, `individual_notices`, `advisories`, `warnings`. Mỗi activity giữ
`all`, `visible` tối đa 3 và `overflow`; shared không xóa dữ liệu riêng. Nhóm theo
rule/ngày/scope thời tiết/nội dung, giữ `activity_ids` và Weather provenance.
Advisory thay đồ chỉ là câu điều kiện cho các category phù hợp trong cùng ngày.

Không có migration hoặc bảng lưu auto notices. Mỗi preview tính lại context hiện
tại và dùng Weather cache 3 giờ hiện hữu; cache miss vẫn có thể cập nhật cache và
quota Travel. Không tăng plan/export revision, ghi receipt/audit/outbox, đóng poll,
đổi decision, màu, β hoặc kết quả bình chọn. Văn bản thủ công trong description
và instruction giữ nguyên qua API hiện tại, không bị parse hoặc nối thêm auto
notices. Triển khai contract/Travel trước, sau đó Trip/Gateway; rollback route mới
không yêu cầu rollback dữ liệu.
