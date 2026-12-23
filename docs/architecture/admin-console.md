# Web quản trị

Phạm vi: tổng quan, tài khoản, chuyến đi (chỉ đọc), vận hành và nhật ký quản trị (một phần FR-AD01). Cấu hình dịch vụ chưa có. Hợp đồng REST: [admin.openapi.json](../api/admin.openapi.json).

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
- Nhật ký nằm ở `trip_audit_logs` và `finance_audit_logs`, xem riêng bằng `?service=`. Lịch sử quỹ của thành viên chỉ đọc danh sách action cố định nên không hiện các lượt xem này.
- Tên người dùng do Gateway lấy từ Identity. Identity không trả lời thì tên là `null`.

## Vận hành

- `GET /admin/health` gom trạng thái 5 service, sự kiện chưa gửi, thao tác dở dang và tác vụ nền. Phần nào không đọc được thì là `null`.
- **Phát lại sự kiện** chỉ nhận sự kiện `FAILED` và giữ nguyên `event_id`, nên nơi nhận đã xử lý rồi sẽ bỏ qua. Lần phát lại thứ hai nhận 409.
- **Thử lại thao tác** dùng `retryNeedsReview` sẵn có của Trip, giữ nguyên `operation_id`. Chỉ nhận thao tác `NEEDS_REVIEW` về thành viên hoặc quỹ.
- Cả hai cần lý do. Nhật ký (`ADMIN_EVENT_REPLAYED`, `ADMIN_OPERATION_RETRIED`) commit cùng thay đổi; không ghi được thì không thực hiện. Sự kiện Finance của chuyến chưa có quỹ không phát lại được vì không có chỗ ghi nhật ký.
- Payload, người nhận và lỗi dạng văn bản không rời service; lỗi không phải mã hiện là `OTHER`.
- Tác vụ của Automation chỉ xem, vì service này chưa có bảng nhật ký. Hàng đợi DLQ của RabbitMQ chưa có trong trang, xem bằng RabbitMQ Management.

## Kiểm thử

`apps/api-gateway/src/admin-proxy.test.ts` kiểm tra lớp Gateway. `scripts/admin-identity-integration.mjs` chạy trong `corepack pnpm identity:test` với PostgreSQL thật. `scripts/admin-trips-integration.mjs` và `scripts/admin-operations-integration.mjs` chạy ở cuối `corepack pnpm finance:test`.
