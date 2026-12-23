# Web quản trị: đợt 1

Phạm vi: tổng quan, tài khoản và nhật ký thao tác tài khoản (một phần FR-AD01). Chuyến đi, tác vụ nền, thử lại và cấu hình dịch vụ chưa có. Hợp đồng REST: [admin.openapi.json](../api/admin.openapi.json).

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
- Khóa không đổi vai trò trưởng nhóm hoặc người giữ quỹ. Giao diện nhắc điều này bằng lời; số chuyến và quỹ bị ảnh hưởng cần API của Trip và Finance ở đợt sau.
- **Chưa phát `AccountStatusChanged`.** Queue `wolfari.automation.v1` khi chạy chỉ bind `AccountEmailRequested`, nên sự kiện này sẽ không có nơi nhận và nằm `FAILED` trong outbox. Automation vẫn hỏi Identity trước khi gửi thông báo, nên tài khoản bị khóa không nhận thông báo.

## Kiểm thử

`apps/api-gateway/src/admin-proxy.test.ts` kiểm tra lớp Gateway. `scripts/admin-identity-integration.mjs` chạy trong `corepack pnpm identity:test` với PostgreSQL thật.
