# Phiếu nghiệm thu trước khi mở Wolfari

Ghi người kiểm tra, thời điểm, cặp SHA, digest, kết quả và đường dẫn bằng chứng đã che thông tin nhạy cảm. Không đánh dấu đạt khi chưa chạy. Giao dịch thật, thư thật và truy vấn tính phí cần phê duyệt riêng. Xem [các bước triển khai](WOLFARI_VPS_DEPLOY.md).

## Điều kiện để chuẩn bị VPS

- [ ] Xác nhận đúng một VPS OCI E5.Flex Ubuntu 24.04 x86_64, Node 24 Linux x64, pnpm 10.34.5 và MinIO Client `mc` AMD64. Kiểm kê CPU, RAM, disk, Docker, volume và dịch vụ hiện có. Có lối vào quản trị dự phòng và không có xung đột.
- [ ] Xác nhận cả hai SHA main đã qua CI, job `package` tạo `paired-amd64` đúng Web-new, manifest `paired-prebuilt-v2` ghi `linux/amd64` và digest khớp. Lưu artifact đã duyệt ở nơi độc lập. Giữ deploy tắt khi chưa đến cửa sổ phát hành.
- [ ] Xác nhận tài khoản vận hành, host key, SSH, reviewer, quyền sudo tối thiểu, systemd, khóa ứng dụng và kho sao lưu. Tách tài khoản tải gói khỏi tài khoản chạy ứng dụng.
- [ ] Kiểm tra riêng DNS của wolfari, wildcard, chứng chỉ, proxy, giới hạn truy cập origin và Full (strict). Giữ nguyên các bản ghi và dịch vụ khác. Không chuyển toàn zone để xử lý một host.
- [ ] Đưa vào máy đích bộ POI và graph Driving đã đối chiếu hash, image OSRM v5.27.1 đúng digest và kiến trúc `linux/amd64`, giấy phép và bản ghi nguồn. Kiểm tra đủ 5 DB, broker, 5 bucket private và quyền riêng của 4 tài khoản MinIO. Không dùng Mailpit trong production.

## Nghiệm thu có kiểm soát

- [ ] Chạy `node scripts/trial.mjs check`, `node scripts/trial.mjs health`, `node scripts/production-readiness.mjs`. Kiểm tra 7 app sau reboot. Chỉ thấy trang công khai và API qua HTTPS. Thử một asset thật, một asset thiếu, /app tải lại, /health và /internal bị chặn, API trả JSON khi chưa xác thực.
- [ ] Kiểm tra kết nối SMTP qua TLS, địa chỉ người gửi và bản ghi xác thực tên miền. Thử đăng ký, đăng nhập, chặn truy cập khi chưa xác minh, nhập mã, liên kết xác minh, hết hạn, gửi lại, đặt lại mật khẩu, đăng xuất và thu hồi phiên. Kiểm tra cookie Secure/HttpOnly, CSRF, giới hạn gửi và IP khách qua proxy. Đổi sang public khi đã duyệt và kiểm tra lại bằng địa chỉ thử.
- [ ] Đối chiếu Client ID công khai của Web build với Identity, URI `/auth/google/callback` trên HTTPS và cấu hình Google Cloud. Thử đăng nhập Google, tải lại, đăng xuất, email trùng, liên kết chủ động trong Hồ sơ và đăng nhập lại đúng user. Kiểm tra hủy cấp quyền và phiên hết hạn.
- [ ] Hai người dùng tạo chuyến, mở lời mời khi chưa đăng nhập, xác minh, tham gia và tải lại. Kiểm tra từ chối, quyền theo vai trò, lịch trùng, lịch trình, bình chọn, quỹ, nhắc việc, thông báo trong app và PDF. Thử tải, đọc và xóa ảnh/biên lai đúng quyền. Đảm bảo người ngoài không đọc được.
- [ ] Kiểm tra tìm kiếm toàn quốc, địa điểm mẫu thuộc nhiều vùng, chỉ đường thật, dự báo Open-Meteo và trường hợp provider không khả dụng. Chỉ bật DSS khi có composite qua strict gate, ranh giới và graph đúng revision. Nghiệm thu ngoài sáu vùng phải hiển thị giới hạn. AI Planner vẫn ẩn.
- [ ] Đặt ngân sách, hạn mức và cảnh báo cho SearchApi. Khi được phép, thử một theo dõi, đối chiếu kết quả và tiền tệ, trạng thái hết hạn mức, tạm dừng và khôi phục. Không trình bày dữ liệu giả khi provider bị tắt.
- [ ] Xác minh người giữ quỹ, tên ngân hàng, tài khoản, số tiền và nội dung VietQR. Đối chiếu thủ công với giao dịch đã duyệt. Kiểm tra tách quyền thành viên và người xác nhận, lịch sử và tổng quỹ.
- [ ] Nếu bật payOS, xác nhận đúng đích nhận đã cấu hình, luồng hủy/trả về và webhook `/api/v1/webhooks/payos`. Nếu bật SePay, kiểm tra `/api/v1/webhooks/bank/sepay` với cơ chế xác thực đã chọn. Kiểm chứng chữ ký sai bị từ chối, thông báo lặp chỉ ghi một lần, sai tiền/tài khoản cần xử lý, đối soát sổ quỹ với sao kê và thông báo. Không lấy redirect trình duyệt làm bằng chứng đã nhận tiền. Giữ kênh chưa duyệt ở trạng thái tắt.
- [ ] Kiểm tra đăng ký công khai không vượt giới hạn sau proxy. Giới hạn Gateway nằm trong bộ nhớ một tiến trình và sẽ đặt lại khi khởi động. Kiểm tra quy tắc Cloudflare theo host, cảnh báo lưu lượng bất thường, hàng đợi, thư lỗi, khiếu nại và hạn mức.

## Phát hành và khôi phục

- [ ] Diễn tập dừng ghi, sao lưu mã hóa, chuyển bản sao ra ngoài máy, phục hồi trên máy sạch và ghi thời gian phục hồi. Đối chiếu DB, hàng đợi, khóa, file riêng, graph và release. Thử chuyển về bản trước với schema tương thích.
- [ ] Kiểm tra tải đồng thời, CPU, RAM, dung lượng, độ trễ, lỗi, chứng chỉ, tình trạng dịch vụ và cảnh báo backup thất bại. Chỉ định người trực và người quyết định ngừng phát hành.
- [ ] Duyệt đúng hai SHA, digest và migration nếu có. Chỉ mở lưu lượng sau khi đạt các bước áp dụng. Thu hồi phê duyệt cục bộ và tắt biến deploy sau phát hành. Theo dõi lỗi sau mở, giữ lại bản trước cùng các asset cũ.
