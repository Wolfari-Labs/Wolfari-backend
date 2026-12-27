# Web quản trị

Phạm vi: tổng quan, tài khoản, chuyến đi (chỉ đọc), vận hành, nhà cung cấp và nhật ký quản trị (FR-AD01). Template và preset chưa có vì chưa có tính năng đọc các bảng đó. Hợp đồng REST: [admin.openapi.json](../api/admin.openapi.json).

Giao diện nằm ở repo riêng [web-admin](https://github.com/Wolfari-Labs/web-admin), chạy ở địa chỉ riêng. Wolfari-web-new không chứa trang quản trị.

## Quyền

- Gateway chỉ mở `/api/v1/admin/*` khi `GATEWAY_ADMIN_ENABLED=true`. Mặc định trả 404.
- Gateway gọi `ValidateSession` và yêu cầu `system_role=ADMIN`. Identity kiểm tra lại trước mỗi lần đọc hoặc ghi. Cả hai dùng role trong database, không dùng role trong JWT, nên hạ quyền có hiệu lực ở request kế tiếp.
- Không có API cấp quyền. Dùng lệnh trên máy chủ, với `DATABASE_URL` của Identity:

```sh
node apps/identity-service/dist/admin-cli.js grant --email <email> --reason "<10-500 ký tự>"
node apps/identity-service/dist/admin-cli.js revoke --email <email> --reason "<10-500 ký tự>"
```

Tài khoản được cấp quyền phải `ACTIVE` và đã xác minh email. Lệnh ghi nhật ký với `system_actor=OPERATOR_CLI` và không in email.

## Khóa tài khoản

- Khóa thu hồi mọi phiên trong cùng transaction. Mở khóa không khôi phục phiên cũ.
- Không thao tác được trên tài khoản Admin, kể cả chính mình (`details.reason=TARGET_IS_ADMIN`).
- `expected_version` và `reason` là bắt buộc. Không ghi được nhật ký thì thay đổi bị hoàn tác.
- Khóa không đổi vai trò trưởng nhóm hoặc người giữ quỹ. `GET /admin/users/{id}/impact` cho biết số chuyến đang mở họ làm trưởng nhóm và số quỹ chưa đóng họ giữ. Service không trả lời thì giá trị là `null`, không phải 0.
- **Chưa phát `AccountStatusChanged`.** Queue `wolfari.automation.v1` khi chạy chỉ bind `AccountEmailRequested`, nên sự kiện này sẽ không có nơi nhận và nằm `FAILED` trong outbox. Automation vẫn hỏi Identity trước khi gửi thông báo, nên tài khoản bị khóa không nhận thông báo.

## Chuyến đi và xem hỗ trợ

- Gateway gọi HTTP nội bộ `/internal/admin/*` của Trip và Finance bằng `GATEWAY_TRIP_SECRET` và `GATEWAY_FINANCE_SECRET`. Mã Admin (`x-admin-user-id`) lấy từ phiên Identity vừa xác nhận cho chính request đó. Hai service này không tự hỏi lại Identity.
- Danh sách và chi tiết chỉ có metadata, kể cả tên chuyến. Không có nội dung kế hoạch hoặc số tiền.
- `POST /admin/trips/{id}/support-view` trả đúng một phạm vi `PLAN` hoặc `FINANCE` và cần lý do. Dòng nhật ký `ADMIN_SUPPORT_VIEWED` commit cùng lượt đọc; không ghi được thì không trả dữ liệu.
- Số tài khoản chỉ còn 4 ký tự cuối. Mô tả, ghi chú, tên chủ tài khoản, hóa đơn và payload của nhà cung cấp không được trả.
- Nhật ký nằm ở `trip_audit_logs` và `finance_audit_logs`, xem riêng bằng `?service=` hoặc gộp cả 5 dịch vụ bằng `?service=all`. Khi gộp, dịch vụ không trả lời được nêu trong `unavailable`. Lịch sử quỹ của thành viên chỉ đọc danh sách action cố định nên không hiện các lượt xem này.
- Tên người dùng do Gateway lấy từ Identity. Identity không trả lời thì tên là `null`.

## Vận hành

- `GET /admin/health` gom trạng thái 5 service, sự kiện chưa gửi, thao tác dở dang và tác vụ nền. Phần nào không đọc được thì là `null`.
- **Phát lại sự kiện** chỉ nhận sự kiện `FAILED` và giữ nguyên `event_id`, nên nơi nhận đã xử lý rồi sẽ bỏ qua. Lần phát lại thứ hai nhận 409.
- **Thử lại thao tác** dùng `retryNeedsReview` sẵn có của Trip, giữ nguyên `operation_id`. Chỉ nhận thao tác `NEEDS_REVIEW` về thành viên hoặc quỹ.
- Cả hai cần lý do. Nhật ký (`ADMIN_EVENT_REPLAYED`, `ADMIN_OPERATION_RETRIED`) commit cùng thay đổi; không ghi được thì không thực hiện. Sự kiện Finance của chuyến chưa có quỹ không phát lại được vì không có chỗ ghi nhật ký.
- Payload, người nhận và lỗi dạng văn bản không rời service; lỗi không phải mã hiện là `OTHER`.
- Tác vụ của Automation có trạng thái `SKIPPED` khi worker chủ động không gửi (đã đọc, liên kết hết hạn, tắt thông báo, quá giờ), khi thông báo đẩy lỗi đã quá 24 giờ hoặc khi lượt kiểm tra giá đã có lượt sau thành công. `SKIPPED` không tính là lỗi.
- **Chạy lại tác vụ** (`POST /admin/jobs/{id}/retry`) chỉ nhận email, thông báo đẩy và lời nhắc `FAILED`. Worker kiểm tra lại người nhận, nguồn và thời điểm trước khi gửi. Thông báo Expo đã nhận thì giữ mã cũ và chỉ đọc lại biên nhận, nên không gửi hai lần. Lượt kiểm tra giá không chạy lại được vì có lịch riêng.
- `GET /admin/jobs?user_id=` cho biết email và thông báo của một tài khoản đã gửi chưa. Không trả người nhận, tiêu đề hay nội dung.
- `GET /admin/payments` liệt kê tiền đã nhận nhưng chưa ghi vào quỹ. `WAITING_HOLDER`: người giữ quỹ xử lý trong ứng dụng. `UNCLAIMED`: không ai trong ứng dụng xử lý được (không rõ quỹ, mã chuyển khoản không còn, hoặc quỹ đã đóng), cần đối chiếu với ngân hàng hoặc cổng thanh toán bằng mã giao dịch. Trang chỉ xem. Số tiền chỉ hiện khi không rõ quỹ. Giao dịch không có mã Wolfari là việc riêng của chủ tài khoản nên không liệt kê. `health` chỉ đếm `UNCLAIMED` trong 30 ngày.
- `dead_letters` đếm tin nhắn trong 5 hàng đợi DLQ của Automation, không đọc nội dung. Broker không trả lời thì là `null`. Xử lý từng tin bằng RabbitMQ Management.

## Nhà cung cấp

| Service    | Module  | Nhà cung cấp                      | Khi tắt                                 |
| ---------- | ------- | --------------------------------- | --------------------------------------- |
| travel     | WEATHER | Open-Meteo, tối đa 9000 lượt/ngày | Trả dự báo đã lưu, ghi `stale`          |
| travel     | PLACES  | Geoapify, tối đa 1000 lượt/ngày   | Còn danh mục Wolfari và kết quả đã lưu  |
| travel     | ROUTE   | OSRM cho bản đồ, không đếm lượt   | Trả đường đi đã lưu                     |
| automation | PRICE   | Nguồn giá vé đang cấu hình        | Ngừng quét, không tạo được theo dõi mới |

- `GET /admin/providers` cho biết công tắc, hạn mức, số lượt hôm nay (theo ngày UTC) và lần gọi gần nhất. Trang chỉ cho biết đã có khóa hay chưa, không trả khóa.
- `PUT /admin/configs/{service}/{module}` nhận đúng `config_key`, `enabled`, `config.daily_limit`, `expected_version`, `reason`. Trường lạ nhận 400 và không được lưu. Chỉ hạ được hạn mức, không vượt mức tối đa trong mã.
- Service đọc `provider_configs` ngay trước mỗi lượt gọi, không cache. Tắt có hiệu lực từ lượt kế tiếp; lượt đang chạy vẫn hoàn tất. Không đọc được cấu hình thì không gọi.
- Mỗi thay đổi ghi `ADMIN_PROVIDER_UPDATED` vào `admin_audit_logs` của service đó, cùng transaction (Travel V013, Automation V012).
- DSS và kiểm tra thời gian di chuyển nền dùng OSRM riêng, không theo công tắc này. Ngưỡng DSS không sửa từ trang quản trị.

## Vận hành trang

1. Chạy `db:migrate` trước khi thay container; readiness của Travel và Automation đòi migration mới.
2. Bật Gateway bằng `GATEWAY_ADMIN_ENABLED=true` và đặt `ADMIN_WEB_ORIGIN` bằng đúng địa chỉ trang quản trị (HTTPS, khác `WEB_ORIGIN` ở production). Khi đã đặt, Gateway chỉ nhận thao tác ghi quản trị từ địa chỉ này. Để `false` thì API trả 404.
3. Đưa bản build của `web-admin` lên địa chỉ đó, chuyển tiếp `/api/v1` về Gateway như trang người dùng. Gói phát hành ghép cặp hiện chưa chứa `web-admin`.
4. Khi có `failed` ở trang Tình trạng: đọc mã lỗi, xử lý nguyên nhân, rồi mới phát lại hoặc thử lại.
5. Khi nhà cung cấp gặp sự cố hoặc gần hết hạn mức: tắt hoặc hạ hạn mức, bật lại sau khi ổn định.

Sau khi nâng cấp, không gỡ bảng mới khi quay về bản cũ: bản cũ bỏ qua chúng.

## Kiểm thử

`apps/api-gateway/src/admin-proxy.test.ts` kiểm tra lớp Gateway. `scripts/admin-identity-integration.mjs` chạy trong `corepack pnpm identity:test` với PostgreSQL thật. `scripts/admin-trips-integration.mjs` và `scripts/admin-operations-integration.mjs` chạy ở cuối `corepack pnpm finance:test`.
