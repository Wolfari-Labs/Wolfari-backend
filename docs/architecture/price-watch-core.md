# Price Watch Core, Worker và Alert H1–H3

## Phạm vi

API133–139 quản lý lượt theo dõi và lịch sử giá. Worker hỗ trợ Google Flights qua SearchApi.io, cache Aviasales qua Travelpayouts và `MOCK_FLIGHT` cho dữ liệu mô phỏng. Các mục H1–H3 dưới đây ghi lại các mốc triển khai ban đầu. [Cấu hình và kiểm tra API giá vé thật](demo-live-providers.md)

## Luồng và quyền

API138 nhận `DELETE /api/v1/price-watches/{id}` với body `{"expected_version": ...}`. Gateway cũng nhận `POST /api/v1/price-watches/{id}/stop` cho các client hiện có. Cả hai gọi cùng lệnh StopPriceWatch, dùng cùng kiểm tra quyền và phiên bản, chuyển watch sang STOPPED và giữ lịch sử giá.

1. Gateway xác thực bearer session rồi gọi `AutomationService` qua gRPC nội bộ bằng secret riêng và correlation ID.
2. Automation gọi `Trip.GetAccessContext` trước mỗi thao tác. Member hiện tại được tạo, list và đọc lịch sử. Chỉ membership đã tạo watch được sửa, pause hoặc resume. Creator hoặc current Owner được stop.
3. Read vẫn hợp lệ với Trip archived nếu caller còn membership. Mọi write bị chặn khi Trip archived, deleted, caller đã rời Trip hoặc dependency không xác định được quyền.
4. `owner_membership_id` giữ danh tính membership lúc tạo. Một user rời rồi rejoin không tiếp quản watch cũ chỉ vì có cùng `user_id`.
5. Lời gọi Trip nằm ngoài transaction Automation. Transaction DB chỉ mở sau khi có access context; callback trên row đã khóa kiểm tra lại user và membership identity trước mutation.

## Dữ liệu và chống lặp

Create bắt buộc `Idempotency-Key` UUID. Unique `(user_id, client_request_id)` được tuần tự hóa bằng advisory lock. Replay cùng trip, membership và request hash trả watch cũ; dùng lại key với intent khác trả `IDEMPOTENCY_CONFLICT`.

Truy vấn được chuẩn hóa thành JSON có thứ tự cố định và SHA-256. Khóa gồm provider, loại vận chuyển, origin/destination, ngày đi/về, journey type, đầy đủ passenger mix, cabin, VND và `departure_at`. Khóa không chứa user, Trip hoặc ngưỡng giá. Vì vậy nhiều watch có thể dùng chung `price_query_groups`; PATCH đổi truy vấn chỉ chuyển watch đang sửa sang group khác.

Provider H1 chỉ cho `MOCK_FLIGHT`; route dùng mã IATA ba chữ cái, origin khác destination. ONE_WAY không có ngày về; ROUND_TRIP bắt buộc ngày về không trước ngày đi. Adults 1–9, tổng hành khách tối đa 9 và infants không vượt adults. Currency chỉ VND, threshold là bigint dương, departure instant phải ở tương lai.

Ngày của `departure_at` tại sân bay đi phải trùng `departure_date`. Múi giờ lấy từ bảng `airports.ts` (22 sân bay dân dụng Việt Nam, mã IATA đối chiếu ngày 2026-12-22 với [danh sách sân bay Việt Nam](https://en.wikipedia.org/wiki/List_of_airports_in_Vietnam)), sau đó mới đến `departure_timezone` do client gửi. Client không gửi múi giờ vẫn được chấp nhận theo ngày UTC như trước. Sân bay không có trong bảng và không có múi giờ thì chấp nhận mọi ngày có thể xảy ra trên Trái Đất. Múi giờ không nằm trong canonical key hay request hash, nên watch và observation cũ không đổi. Bảng sân bay được trả trong `GET /price-watch-capabilities`.

Update, pause, resume và stop bắt buộc `expected_version`. Nếu version khác, API trả `VERSION_CONFLICT` kèm `current_version`. PATCH không làm thay đổi dữ liệu giữ nguyên version. Đổi threshold bật lại `alert_armed`, đồng thời giữ `last_alert_price` và `last_alert_at`. STOPPED và EXPIRED là terminal; resume chỉ từ PAUSED và trước departure.

## Đọc trang và riêng tư

Watch sắp theo `created_at DESC, id DESC`; observation sắp theo `observed_at DESC, id DESC`. Cursor được HMAC và ràng buộc với loại collection cùng Trip/watch cha, nên không thể tái dùng chéo Trip hoặc sửa nội dung.

Observation được đọc từ query group hiện tại của watch. Response không lộ watch/user/Trip khác dùng chung group. `fare_metadata` chỉ giữ bốn key an toàn: `provider_fare_id`, `carrier_code`, `fare_class`, `baggage_summary`.

## Migration và vận hành

Automation V002 thêm `owner_membership_id uuid NOT NULL` và index `(trip_id, owner_membership_id, status)`. Migration dừng bằng `PRICE_WATCH_MEMBERSHIP_BACKFILL_REQUIRED` nếu đã có watch legacy; không đoán membership từ `user_id`.

Automation V003 thêm `price_query_attempts.next_attempt_at` và index claim cho attempt `PENDING/RUNNING`. `next_attempt_at` là thời điểm đủ điều kiện retry; `claim_until` chỉ là hạn lease. V004 thêm `price_alert_candidates` và `price_watch_trip_lifecycle`. Price Watch dùng schema đến V004; runtime Automation hiện yêu cầu thêm Notification V005. Các migration/checksum cũ không bị sửa.

Gateway và Automation dùng `GATEWAY_AUTOMATION_SECRET`; cursor dùng `AUTOMATION_CURSOR_SECRET`. Cả hai secret tối thiểu 32 byte và được `env:init` phân phối đúng endpoint. gRPC bind loopback ở local/test, trừ Docker Compose stack: ở đó các app chạy chế độ `container` và gọi nhau bằng tên service (xem [docker-compose-stack.md](docker-compose-stack.md)). Production hiện fail closed cho đến khi có TLS.

## Scheduler, attempt và lease H2

UTC được chia thành các slot `00:00`, `06:00`, `12:00`, `18:00`. Scheduler dùng `FOR UPDATE SKIP LOCKED`, unique `(query_group_id, scheduled_slot)` và không tạo backlog cho các slot đã bỏ lỡ. Group chỉ được chạy khi còn ít nhất một watch `ACTIVE` chưa hết hạn. Create/resume/chuyển query đánh thức group; pause/stop/chuyển khỏi group tắt group khi không còn watch active. Watch đến `expires_at` được chuyển `EXPIRED` và tăng version.

Attempt được claim với `claim_owner`, `claim_until` và `attempt_count`. Finalize luôn kiểm tra cả owner và generation `attempt_count`, nên kết quả từ worker đã mất lease không thể ghi đè worker mới. Provider chạy ngoài transaction. Crash trước finalize được reclaim sau lease; crash ở lượt provider cuối được chuyển `FAILED/LEASE_EXHAUSTED` mà không gọi vượt giới hạn.

Một attempt có lần gọi đầu và tối đa năm retry sau 10 giây, 30 giây, 2 phút, 5 phút và 15 phút. Success ghi observation cùng transaction với trạng thái `SUCCEEDED`; `NO_RESULT` không ghi observation; lỗi tạm thời giữ cùng attempt ở `PENDING`; lỗi vĩnh viễn hoặc hết lượt thành `FAILED`. Slot mới vẫn được phép chạy sau một slot lỗi. `last_error` chỉ lưu mã an toàn và lịch sử giá cũ không bị xóa.

Adapter H2 chỉ hỗ trợ `MOCK_FLIGHT`, không gọi mạng. Giá, fare ID và metadata được sinh xác định từ canonical key + scheduled slot. Metadata lưu và trả ra chỉ gồm whitelist đã nêu ở trên. Worker mặc định tắt, được bật rõ ràng trong test/demo; production không được bật mock.

## Rule alert và cooldown H3

Worker ghi observation và đánh giá toàn bộ watch `ACTIVE` còn hạn của query group trong cùng transaction. Mỗi watch giữ ngưỡng, cooldown và trạng thái riêng dù dùng chung một truy vấn provider.

- Chỉ `price < threshold_price` đủ điều kiện cảnh báo. Giá bằng hoặc cao hơn ngưỡng không cảnh báo và bật lại `alert_armed`.
- Watch chưa từng alert tạo candidate `FIRST`.
- Sau khi giá đã quay về ngưỡng rồi giảm xuống, watch tạo `REARMED`.
- Nếu chưa re-arm, giá phải giảm thêm ít nhất 5% so với `last_alert_price` để tạo `DROP_5_PERCENT`. Phép tính dùng bigint, không dùng số thực.
- Hai alert thành công phải cách nhau ít nhất 24 giờ; đúng mốc 24 giờ được phép. Observation trong cooldown không tạo lịch chờ và không tiêu thụ trạng thái. Watch chỉ được đánh giá lại khi có observation thành công mới.
- PATCH đổi threshold hoặc canonical query bật lại `alert_armed` nhưng giữ `last_alert_price` và `last_alert_at`, nên không bỏ qua cooldown.

Mỗi watch chỉ có tối đa một candidate `PENDING/PROCESSING`. Observation mới supersede candidate cũ. Candidate giữ `watch_version` và `observation_id`; khi hoàn tất, repository khóa lại candidate/watch, kiểm tra version, trạng thái, query group, observation mới nhất, hạn watch và rule hiện tại trước khi ghi kết quả. Vì vậy worker cũ, observation cũ hoặc cấu hình đã đổi không thể gửi cảnh báo sai.

## Notification và quyền hiện tại

Alert worker claim candidate bằng lease, tối đa sáu lần với backoff 10/30/120/300/900 giây. Trước khi tạo notification, worker gọi `Trip.GetAccessContext` ngoài transaction Automation. Trip phải đang `ACTIVE` và `membership_id` hiện tại phải đúng bằng `owner_membership_id` lúc tạo watch.

Khi kiểm tra thành công, cùng một transaction cập nhật `last_alert_price`, `last_alert_at`, tắt `alert_armed`, tăng version, tạo notification `PRICE_ALERT/AVAILABLE` có dedupe key và hoàn tất candidate. Nếu transaction thất bại, không phần nào được commit. `AVAILABLE` chỉ là bàn giao cho module Notification; H3 không tạo delivery push/email và không mở rộng Identity contract.

## Lifecycle bất đồng bộ

Queue durable `wolfari.automation.price-watch.v1` chỉ nhận `MemberLeft`, `MemberRemoved`, `TripArchived`, `TripDeleted`, `TripReopened`. Consumer validate event contract, dedupe bằng inbox và retry qua năm hàng đợi TTL trước khi vào DLQ.

- Member leave/remove stop watch gắn với chính `aggregate_id` membership cũ. Cùng `user_id` rejoin bằng membership mới không làm sống lại hoặc bị dừng nhầm.
- Archive pause watch đang active và suppress candidate mở.
- Reopen chỉ cập nhật lifecycle revision; watch vẫn paused cho đến khi creator chủ động resume qua API và quyền hiện tại được kiểm tra lại.
- Delete stop watch active/paused và là terminal; event reopen đến sau không hồi sinh trạng thái đã xóa.
- Event Trip được áp dụng theo `export_revision`; duplicate và revision cũ không lặp effect. Sau mỗi effect, query group được đối soát lại theo các watch active còn hạn.

Event lifecycle giảm cửa sổ xử lý nền nhưng không thay thế kiểm tra quyền đồng bộ ở API hoặc ngay trước notification.

## Các mốc sau

- Notification I1 đã tiếp quản phần preference/device/inbox/read cho bản ghi `AVAILABLE`; push/email delivery và receipt runtime vẫn thuộc I2.
- Adapter Travelpayouts đã được bổ sung sau H3. Giá tham khảo lưu kèm nguồn và thời điểm nhà cung cấp tìm thấy giá. [Hướng dẫn bật nguồn thật](demo-live-providers.md)
- Cần bổ sung quan sát vận hành cho backlog/DLQ và kiểm thử production transport; H3 hiện chỉ chứng minh local với provider mock.

## Dispatch eligibility and database contention

Claim and reclaim require at least one ACTIVE watch in the same query group whose expiry is still in the future. The predicate runs before ordering and limiting candidates, so an ineligible older group cannot hide a later eligible one. Pausing, stopping or expiring the last active watch before the claim statement prevents another provider dispatch. Ineligible attempts stay dormant without consuming a generation or changing their owner/lease; resuming a watch can make the saved attempt eligible again. A request already claimed before pause is in flight and cannot be retroactively cancelled by this predicate. Alert finalization still rechecks watch version/status/membership.

Price Watch repository transactions retry once only after a definite PostgreSQL deadlock (40P01) rollback. The bound is two total transaction attempts, scoped to the watch, worker, alert and lifecycle repositories. Every attempt rereads the relevant versions, statuses and lease owner/generation. Provider fetch, Trip access and other external I/O stay outside the callback: completing a fetched quote can retry its SQL work without fetching again or consuming another provider attempt. Constraint/domain errors, timeouts, connection errors and ambiguous commit outcomes are not retried.

This is bounded deadlock recovery, not proof that all deadlocks are eliminated. The existing two-second Automation RPC deadline is unchanged; a transaction may finish after the caller times out. Retry does not make cross-service access checks atomic. PostgreSQL documents consistent lock ordering and retry after a deadlock in its [locking guidance](https://www.postgresql.org/docs/17/explicit-locking.html); the narrow retry policy above is this project's implementation choice.

At the H3 checkpoint, observations came from MOCK_FLIGHT and price alerts identified simulated data in Vietnamese. The current worker also accepts TRAVELPAYOUTS_CACHE observations and checks their freshness before creating alerts.
