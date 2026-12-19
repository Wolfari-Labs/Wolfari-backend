# Wolfari · Điều kiện phát hành Web-new và Backend

**Bản ứng viên để kiểm tra. Chưa mở production.** Mỗi lần phát hành gắn với hai commit main và một SHA-256 của gói AMD64. Đối chiếu kết quả của đúng lượt chạy trước khi cho phép cài. Xem [hướng dẫn VPS](WOLFARI_VPS_DEPLOY.md) và [phiếu nghiệm thu](WOLFARI_MANUAL_CHECKLIST.md).

## Phạm vi

Web-new gọi Gateway cùng nguồn tại `/api/v1`. Chỉ phát hành chức năng có API thật. Build API loại module Tasks, AI Planner, Discover, Share công khai, Admin và luồng Web Push mẫu. Web-new hỗ trợ đăng nhập và liên kết Google khi cấu hình đủ OAuth ở Identity và Client ID công khai lúc build. Mời vào chuyến bằng liên kết hoặc mã vẫn hoạt động. Bản mock dùng thư mục riêng, không đưa lên VPS.

Profile production có ba chế độ đăng ký, yêu cầu xác minh email trước khi đăng nhập bằng mật khẩu và kiểm tra giới hạn truy cập. Cần cấu hình SMTP và thử nhận email xác minh trước khi chuyển từ closed sang public. Giữ VietQR theo tài khoản nhận của người giữ quỹ, xác nhận thủ công và các kênh hiện có khi đủ cấu hình. payOS có một kênh cấu hình chung, SePay nhận webhook có xác thực. MoMo sandbox tắt. Không mở rộng hệ thống liên kết ngân hàng trong bản này.

## Kiểm tra thay đổi xác thực ngày 19/12/2026

[Xem kết quả kiểm thử hai repo](docs/architecture/identity-validation.md). Web-new cần có hợp đồng Identity mới trên main trước khi chạy đóng gói chung. Đặt biến Actions `VITE_GOOGLE_OAUTH_CLIENT_ID` ở repo Backend để bật Google cho gói chung. Bản build độc lập của Web-new dùng biến cùng tên ở repo Web-new. Đối chiếu với Client ID của Identity, không chuyển secret cho Web. Dùng cùng ID khi chạy smoke để kiểm tra cả đăng nhập và liên kết qua Google giả lập.

Khi nâng cấp, kiểm tra riêng cấu hình đang dùng trong `/etc/wolfari/apps`. Việc đổi mặc định cho cấu hình mới không cập nhật tệp đã có trên máy chủ. Xác minh tên miền gửi, kiểm tra thư đến và thử callback Google thật qua HTTPS trước khi mở đăng ký công khai.

## Bằng chứng chuẩn bị ngày 18/12/2026

Xem [kết quả chuyển sang AMD64](deployment/VERIFICATION.md) cho các phép thử mới. Bảng dưới đây lưu các lần chuẩn bị tại máy phát triển. Cần chạy lại CI trên hai SHA mới sau khi đưa thay đổi lên main. Gói cũ thiếu thông tin nền tảng sẽ bị từ chối.

| Hạng mục | Trạng thái tại lúc kiểm tra | Giới hạn |
| --- | --- | --- |
| Kiểu API, build và kiểm tra tĩnh | PASS | 193 method/path, 30 module kiểu Web-new. Không đổi hợp đồng REST. |
| Kiểm tra trình duyệt local | PASS | Chromium, 2 tài khoản tạm, Mailpit, xác minh, khôi phục phiên, tạo chuyến qua API, hiển thị trên Web, tìm Chợ Hàn và nhận lời mời. 7 tiến trình Backend, PostgreSQL riêng, dữ liệu 49 điểm. Chạy cấu hình local, không dùng thư thật. |
| Dữ liệu local | PASS | 5 DB, 58 migration, bản sao sạch đã thử phục hồi. Snapshot 1.218.632 điểm, 34 mã tỉnh/thành, 49 điểm chuẩn. OSRM Driving trả tuyến thật. |
| Caddy, cài dependency và rollback | PASS cục bộ | Caddy 2.11.9 với TLS tạm và Gateway thật trên Linux x86-64. Kiểm tra quyền đọc cấu hình và import dependency. Thử đổi bản và quay lại với systemd, HTTP giả lập. |
| CI của bản ứng viên | Tra cứu theo SHA | [Backend](https://github.com/Wolfari-Labs/Wolfari-backend/actions/workflows/contracts.yml), [Web-new](https://github.com/Wolfari-Labs/Wolfari-web-new/actions/workflows/ci.yml), [gói AMD64](https://github.com/Wolfari-Labs/Wolfari-backend/actions/workflows/paired-release.yml). Job deploy phải bị bỏ qua khi push. |
| OCI, DNS, Cloudflare, systemd và dung lượng thực | NOT RUN | Người vận hành đã tạo VPS E5.Flex. Chưa kiểm tra trực tiếp máy, HTTPS thật, tải vận hành, reboot hoặc phục hồi ngoại vi. |
| Provider thật và đối soát tiền | NOT RUN | Chưa gửi thư, gọi SearchApi có phí hay giao dịch thật. Cần nghiệm thu riêng, kể cả thời tiết và thông báo. |
| DSS nâng cao và media | Chưa đủ dữ liệu | Chưa xác nhận composite cho sáu vùng, graph đi bộ, xe đạp hoặc ảnh POI. Giữ tính năng phụ thuộc ở trạng thái tắt. |

## Kiểm tra lại

Từ hai checkout cùng cấp, cài dependency theo lockfile, dùng Node 24 và Corepack. Chạy build Backend trước. Web-new chạy `node scripts/gen-api.mjs --check`, kiểm tra định dạng, lint, typecheck, test và build với `VITE_DATA_MODE=api`, `VITE_REQUIRE_VERIFIED_EMAIL=true`. Chạy `corepack pnpm test`, `corepack pnpm contracts:rest`, `corepack pnpm lint` tại Backend. CI còn chạy các nhóm tích hợp dùng Docker.

Chạy `node scripts/paired-smoke.mjs` từ Backend với Docker local, Python 3 và Playwright Chromium. Script đọc Web-new/dist, tạo project Compose ngẫu nhiên, cổng và cấu hình tạm, thực hiện migration và nạp dữ liệu chuẩn rồi dọn tài nguyên của lần thử. Có thể chọn thư mục build API khác bằng `WOLFARI_SMOKE_WEB_DIST` tương đối với Web-new. Không trỏ vào dịch vụ thật.

**Có thể chuẩn bị cài VPS** khi cả ba lượt CI nêu trên đạt, hai đầu main khớp và gói có kiểm chứng. **Chỉ mở cho người dùng** sau khi kiểm tra hạ tầng, nhà cung cấp đã bật, dữ liệu, sao lưu, khôi phục, HTTPS và quyền truy cập theo phiếu nghiệm thu. Không bật deploy bằng một lần push.
