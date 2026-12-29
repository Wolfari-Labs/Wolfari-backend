# Chạy cặp Backend và Web-new

## Phát triển hằng ngày

Đặt hai checkout `Wolfari-backend` và `Wolfari-web-new` cạnh nhau. Dùng Node 24 và Corepack. Chạy từ Backend trong terminal dành cho phát triển.

```powershell
corepack pnpm dev:pair start
```

Lệnh kiểm tra cấu hình, cổng ứng dụng, kết nối TCP tới hạ tầng và lịch sử migration của 5 database bằng giao dịch chỉ đọc. Sau đó launcher build Backend, chạy 7 ứng dụng, chờ `dev:check` đạt rồi mới chạy Web API tại [http://127.0.0.1:5173](http://127.0.0.1:5173). Proxy lấy cổng Gateway từ cấu hình local. Bấm Ctrl+C để dừng cả hai. Docker và dữ liệu local được giữ nguyên.

Để chỉ kiểm tra trước khi khởi động, chạy `corepack pnpm dev:pair check`. Chạy khi hai server đã dừng. Kiểm tra TCP không xác nhận quyền bucket, đăng nhập broker hay gửi thư. Lệnh không cài dependency, khởi tạo cấu hình, tạo volume, sửa schema hoặc tự dừng tiến trình đang chiếm cổng.

### Chuẩn bị lần đầu

1. Cài `corepack pnpm install --frozen-lockfile` tại từng repo. Mỗi repo dùng phiên bản pnpm ghi trong `package.json`. Không đồng bộ phiên bản bằng cách sửa lockfile.
2. Dùng [hướng dẫn Backend](../docs/architecture/development-environment.md) để chuẩn bị **hạ tầng phát triển riêng**. Trước `env:init`, kiểm tra phiên shell không có khóa SearchApi hay cấu hình production. Nếu đã có dữ liệu, đối chiếu `corepack pnpm db:doctor` trước thay đổi. Không dùng `db:repair`, reset hay xóa volume để vượt qua lỗi.
3. Đặt `WEB_ORIGIN=http://127.0.0.1:5173` trong `apps/api-gateway/.env`. Dùng đúng host này khi mở Web. Nếu thử liên kết email, đặt `IDENTITY_LINK_BASE_URL` trong Identity và `TRIP_INVITATION_LINK_BASE_URL` trong Trip về cùng origin. Đặt `IDENTITY_VERIFY_LINK_PATH=/verify-email` và `IDENTITY_RESET_LINK_PATH=/reset-password` trong Identity.
4. Dùng Mailpit local, tắt thanh toán thật, worker kiểm tra giá và Push trong môi trường ghép đôi. Web chạy ở chế độ API. Khi cần mô phỏng yêu cầu xác minh email của bản phát hành, đặt `VITE_REQUIRE_VERIFIED_EMAIL=true` trong Web `.env.local`. Các biến `VITE_*` đều có thể bị đọc trong trình duyệt.
5. Khi thay đổi hợp đồng, chạy `node scripts/gen-api.mjs --check` trong Web, sau đó chạy lại kiểm tra ghép đôi.

| Lỗi                                                              | Cách đối chiếu                                                                                           |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `INSTALL_FROZEN_DEPENDENCIES_IN_BOTH_REPOS`                      | Kiểm tra tên thư mục sibling, Node, Corepack và lần cài ở từng repo.                                     |
| `DEV_PROFILE_REQUIRED` hoặc `LOCAL_*`                            | Dùng shell phát triển. Đối chiếu cấu hình từng app với root local, không sao chép secret production.     |
| `BUSY_PORT_*`                                                    | Xác định ứng dụng đang dùng cổng. Không tự dừng tiến trình của dự án khác.                               |
| `INFRA_UNAVAILABLE_*`                                            | Kiểm tra Docker Desktop và hạ tầng local đã khởi động hay chưa.                                          |
| `CHECK_LOCAL_SCHEMA_*` hoặc `CHECK_LOCAL_ENV_FILES_AND_DATABASE` | Kiểm tra các file cấu hình, `db:doctor`, lịch sử và checksum. Giữ nguyên database nếu chưa rõ nguồn gốc. |

## Staging tạm thời của mỗi gói

Workflow [paired-release](../.github/workflows/paired-release.yml) ghim hai SHA, build API và chạy [paired-smoke](../scripts/paired-smoke.mjs) trước khi tạo artifact. Mỗi lượt dùng project Compose tên ngẫu nhiên, cổng động, 5 database riêng, MinIO, RabbitMQ, Mailpit và dữ liệu POI mẫu. Trình duyệt chỉ nối tới Web loopback. Google dùng issuer giả lập, thời tiết dùng fixture. Lifecycle Trip được bật trong môi trường này để kiểm thử với Finance. Trạng thái cờ trên VPS phải được nghiệm thu riêng. Kết thúc lượt, harness dừng đúng tiến trình và dọn project tạm do nó tạo.

Để tái hiện, chuẩn bị Docker local và Playwright Python đúng phiên bản của workflow trong môi trường ảo, cài Chromium, build Backend rồi build Web API với đúng các biến công khai trong bước build Web của workflow. Chạy `node scripts/paired-smoke.mjs` từ Backend trong cùng shell, giữ cùng giá trị `VITE_GOOGLE_OAUTH_CLIENT_ID`. Không truyền client secret thật. Thiếu client ID sẽ bỏ qua phần Google ở local. Bản đóng gói CI yêu cầu client ID. Chế độ `--google-live` là quy trình tương tác riêng, bị chặn trong CI.

### Ma trận nghiệm thu

| Phạm vi                  | Bằng chứng tự động cần xem trên đúng cặp SHA                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tài khoản                | Chromium, nhận thư qua Mailpit, mã và liên kết xác minh, đổi mật khẩu, reload, Google giả lập, từ chối state sai.                                                                   |
| Thành viên và lịch trình | Chủ chuyến tạo và mời, thành viên nhận lời. POST qua proxy, gửi lại cùng khóa chỉ tạo một hoạt động, phiên bản cũ trả 409. Mở lịch trình từ phiên thứ hai để kiểm tra hiển thị.     |
| PDF và quyền             | Thành viên tải PDF private qua proxy, rời chuyến từ giao diện, mất quyền đọc cả Plan và PDF, chủ chuyến vẫn đọc được. `trip:members:test` kiểm tra thêm xóa thành viên và xung đột. |
| Quỹ và tệp               | `demo:acceptance`, `finance:test`, `identity:test` và `trip:test` kiểm tra quỹ, kỳ thu, sổ quỹ, bàn giao, quyết toán, avatar, ảnh bìa và quyền đọc biên lai.                        |
| Nhắc việc và thông báo   | `mobile:completion:test`, `notification:test` và `finance:notification:test` kiểm tra quyền, lịch nhắc, xử lý lại và nhận thông báo trong app.                                      |

### Nghiệm thu ngoài CI

Staging tạm không có hostname cố định và không mô phỏng sự cố toàn VPS. Không dùng dữ liệu thật để chạy suite này. Trước khi công nhận production, đối chiếu [phiếu nghiệm thu](PAIRED_RELEASE.md#nghiệm-thu-production) trên đúng release. Tách bằng chứng nhận thư thật, Google thật, HTTPS, cấu hình provider, reboot và phục hồi. Chỉ thực hiện thao tác cần tài khoản, gửi thư hay gián đoạn dịch vụ trong phạm vi được chủ hệ thống duyệt. Lưu thời gian, hai SHA, kết quả từng mục và liên kết bằng chứng đã che dữ liệu riêng tư. Mục chưa chạy ghi `NOT RUN`.
