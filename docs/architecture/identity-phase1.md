# Identity — email/Google auth, hồ sơ, phiên và avatar

## Cập nhật chính sách mật khẩu ngày 05/11/2026

Theo yêu cầu giảm độ dài tối thiểu, mật khẩu mới khi đăng ký, đặt lại hoặc đổi mật khẩu nhận **8–128 Unicode code points**. Backend, OpenAPI, helper local, Web và mobile phải áp dụng cùng giới hạn. Không trim/normalize mật khẩu, không thêm yêu cầu bắt buộc chữ hoa/ký hiệu; giữ Argon2id, giới hạn tần suất và thu hồi phiên sau reset/change. Đăng nhập vẫn đối chiếu hash của mật khẩu đã lưu, không áp giới hạn mới để loại tài khoản cũ. Đây là thay đổi runtime theo yêu cầu hiện tại, không sửa nội dung SRS lịch sử.

Kiểm thử biên gồm 7/8/128/129 ký tự ASCII và Unicode; integration dùng mật khẩu giả dài đúng 8 ký tự cho cả đăng ký/reset/change, kiểm tra dữ liệu sai không tạo tài khoản, không tiêu thụ reset token và không thu hồi phiên trước khi thay đổi hợp lệ.

## Phạm vi và quyết định

Identity hiện thực email auth và Google OAuth cho FR-ID01/FR-ID02 trên schema hiện có. Phạm vi nền được đồng bộ vào bộ SRS v2.3, DDL/API/Event v1.1 và ERD v1.2 chính thức; xem [danh mục tài liệu](../README.md). Khóa/mở khóa bởi Admin được bổ sung sau, xem [Web quản trị](admin-console.md). Đổi email, xóa tài khoản, unlink Google và Google Sign-In native trên mobile chưa thuộc phạm vi này. Web-new đã có callback và thao tác liên kết trong Hồ sơ. Không sửa V001 hay bổ sung migration cho OAuth.

Google bổ sung API003 `POST /auth/google`, API170 `POST /auth/reauthenticate` và API169 `POST /me/oauth/google`. Mã Google được đổi qua adapter trước khi mở transaction; xác minh ID token, email đã xác minh và định danh `sub`. Email trùng với tài khoản chưa liên kết trả `409 STATE_CONFLICT`, `details.reason=GOOGLE_LINK_REQUIRED`; người dùng phải đăng nhập tài khoản cũ, xác thực lại rồi chủ động liên kết. Sau liên kết, email/password và Google truy cập cùng `user_id`. Tài khoản chỉ có Google có thể tạo mật khẩu qua `POST /me/password` sau khi xác thực lại, hoặc qua flow quên mật khẩu. Gate đăng ký áp dụng cho user Google mới; user đã liên kết tiếp tục đăng nhập theo trạng thái tài khoản.

Google OAuth là cấu hình tùy chọn. Thiếu cấu hình hoàn toàn thì API003/API169 và nhánh Google API170 trả `404 RESOURCE_NOT_FOUND`; nhánh mật khẩu API170 vẫn hoạt động. Reauthentication token sống 5 phút, gắn user và session family, audience `wolfari.reauth`, không thay access token. Khi liên kết, Identity kiểm tra lại phiên chưa thu hồi và user `ACTIVE`. [Hướng dẫn Google OAuth và bàn giao Web-new](google-oauth.md) mô tả cấu hình, hợp đồng và luồng giao diện. Việc dùng reauthentication cho API015/API163 nằm ngoài đợt này.

Gateway cung cấp REST `/api/v1` và chỉ proxy danh sách route Identity được khai báo. Đây là ngoại lệ HTTP nội bộ cho Identity so với định hướng gRPC chung. Gateway không có credential database. Identity sở hữu `identity_db`, credential, phiên, token, outbox và bucket avatar private. Ba RPC của đợt 1 là `ValidateSession`, `GetProfiles`, `GetAccountEmailDelivery`; Invitations bổ sung `GetInvitationIdentity` chỉ cho Trip. Catalog hiện có 33 RPC, trong đó Identity có bốn. Caller được đối chiếu với catalog và service secret riêng. Metadata caller chỉ là khai báo, chưa thay thế TLS/mTLS cho production. Transport plaintext bị chặn khi `NODE_ENV=production`.

Automation đợt Identity xử lý `AccountEmailRequested`; Invitations bổ sung `MemberInvited`/`MemberJoined` ở consumer riêng. Catalog có 19 event nhưng chỉ ba event này có luồng runtime hiện hành. Identity ghi one-time token và outbox cùng transaction. Relay claim bằng lease, publish persistent + mandatory, chờ publisher confirm rồi đánh `PUBLISHED`. Consumer lưu inbox/notification/delivery cùng transaction trước khi ack. SMTP được gửi ngoài transaction qua Mailpit local; có năm khoảng retry 10 giây, 30 giây, 2 phút, 5 phút, 15 phút. Event sai/không biết vào DLQ. Email chỉ lấy link qua RPC ngay trước lúc gửi; event và database Automation không lưu link plaintext. SMTP có ngữ nghĩa ít nhất một lần: crash sau khi SMTP nhận thư nhưng trước khi lưu `SENT` có thể tạo email lặp, dù inbox/event được dedupe.

## Web và mobile

`X-Client-Type: web|mobile` mặc định `web`. Web nhận access JWT trong JSON và refresh token chỉ ở cookie `HttpOnly; SameSite=Lax; Path=/api/v1/auth`; local HTTP loopback không dùng `Secure`, production cần HTTPS/Secure. Mobile nhận cả access và refresh trong JSON, không gửi cookie. Không được gửi đồng thời cookie và body refresh. Access token sống 15 phút; refresh rotation không kéo dài thời hạn tuyệt đối 30 ngày của family. Reuse token cũ thu hồi cả family, kể cả token mới vừa trả cho request đồng thời. Khi logout, đổi/reset mật khẩu hoặc thu hồi session, access token của family bị chặn từ request kế tiếp bởi `ValidateSession` kiểm tra database.

Web gọi `GET /api/v1/auth/csrf` với refresh cookie, rồi gửi `X-CSRF-Token` và `Origin` hợp lệ cho refresh/logout. Cùng-origin mặc định local là `http://127.0.0.1:3000`. Access token của web chỉ nên giữ trong bộ nhớ ứng dụng, không lưu localStorage. Đăng nhập mật khẩu chỉ tạo phiên sau khi email được xác minh. Trước bước đó, gửi lại mã bằng `POST /auth/email-verifications` với `{email}` và không kèm Bearer. Khi đã đăng nhập, dùng Bearer và body rỗng. Header `Authorization: Bearer <access_token>` cần cho `/me`, avatar và quản lý session. `GET /api/v1/auth/local/verify|reset?token=...` chỉ là trang hỗ trợ local; GET không tiêu thụ token, người dùng phải nhấn xác nhận. Email có thể xem tại `http://127.0.0.1:8025`.

Request/response, status, cookie, `expected_version`, allowlist và lỗi được mô tả trong [OpenAPI Identity](../api/identity.openapi.yaml). Auth và error response đặt `Cache-Control: no-store`, không trả hash, ciphertext, mật khẩu hay link một lần trong projection. `GET /me/avatar` là ảnh PNG private, không có object URL công khai. Upload JPEG/PNG tối đa 10 MiB trả `object_key`; sau đó `PATCH /me` với `expected_version` mới gắn ảnh vào hồ sơ. `GetProfiles` chỉ trả thêm `avatar_version` cho Trip khi tài khoản đang hoạt động và có ảnh. `GET /api/v1/trips/{trip_id}/members/{member_id}/avatar` trả ảnh WebP tối đa 96 × 96 với `private, no-store`. Trip đối chiếu cả hai tư cách thành viên trước và sau khi gọi `GetAvatarThumbnail` của Identity. Chỉ Trip được gọi RPC này. Không trả khóa lưu trữ hoặc đường dẫn công khai.

## Vận hành và kiểm thử

Demo local bổ sung `session_id` vào login/refresh: ID bản ghi refresh session hiện tại, thay đổi sau rotation và khác JWT `sid` (family ID). Logout nhận ID này để thu hồi cả family; Web giữ ID trong bộ nhớ và lấy CSRF mới trước logout. Không đổi database hay semantics thu hồi phiên.

`IDENTITY_VERIFY_LINK_PATH`/`IDENTITY_RESET_LINK_PATH` mặc định giữ helper local cũ; demo đặt `/verify-email` và `/reset-password`, base `http://localhost:5273`. Chỉ nhận path nội bộ, không nhận URL redirect bên ngoài. [Runbook demo](local-demo.md) ghi đầy đủ cấu hình. Gateway `GATEWAY_LOCAL_RATE_LIMIT_MULTIPLIER` mặc định 1, demo 20; chỉ nhận số nguyên 1–20 và production chỉ chấp nhận 1.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm env:init
corepack pnpm infra:up
corepack pnpm db:migrate
corepack pnpm dev
```

Terminal khác chạy `corepack pnpm dev:check`. Mailpit dùng SMTP 1025 và UI 8025; tất cả port bind `127.0.0.1`. `GET /health/ready` của Gateway kiểm tra readiness Identity và Trip; `GET /health/dependencies` trên Identity và Automation báo broker/SMTP cùng số outbox/delivery chờ. Lỗi mail/broker không khiến login mất readiness. `pnpm env:init` bổ sung cấu hình còn thiếu vào `.env` hiện có, giữ secret đã có. Đổi `.env` cần khởi động lại launcher.

`corepack pnpm identity:test` tạo Compose project, database, queue, bucket, port và Mailpit riêng; tự dọn volume thử. Không chạy fixture phá lỗi trên dữ liệu phát triển. `corepack pnpm db:test` tiếp tục kiểm tra nền database. Chỉ thử local với Mailpit, không cấu hình SMTP thật. Việc bật TLS/mTLS, service discovery, limiter phân tán, quan sát/alerting và bảo đảm vận hành production nằm ở đợt runtime tiếp theo.

Delivery thất bại hết retry giữ `FAILED`. Sau khi sửa nguyên nhân SMTP, operator local có thể gọi `corepack pnpm identity:replay-email --delivery-id <uuid> --reason <ticket>`; lệnh chỉ nhận delivery lỗi SMTP còn `token_id`, chỉ kết nối `automation_db` loopback và không replay token sai/hết hạn. `--reason` là mã ticket ngắn không chứa thông tin nhạy cảm. Outbox `FAILED` cần được kiểm tra thủ công trước khi can thiệp; không tự xóa hoặc tự đánh `PUBLISHED`.
