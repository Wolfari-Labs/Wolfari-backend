# Cảnh báo nội bộ Wolfari

Timer này chỉ đọc trạng thái trên VPS Linux production. Cần bản [wolfari-ops](WOLFARI_OPS.md) đã duyệt có `readiness --json` và `status --json`, Node 24, systemd, Docker và các tên container production chuẩn. RabbitMQ sử dụng vhost mặc định. Monitor không nhận URL, không dùng dịch vụ bên ngoài và không gửi journal lên GitHub.

## Cài và kiểm tra

1. Đối chiếu SHA-256 của ba file bên dưới với Git blob LF trên commit Backend đã review. Chỉ cài từ bản đối chiếu do quản trị viên giữ riêng. Không lấy mã từ thư mục ứng dụng đang chạy hoặc nơi tài khoản upload có quyền ghi.
2. Kiểm tra các thư mục cha thuộc root, không có liên kết hoặc quyền ghi ngoài dự kiến. Nếu đã cài, lưu bản cũ và xác nhận đúng file cần cập nhật trước khi thay.

| File nguồn | Đích trên VPS | Chủ sở hữu và mode |
| --- | --- | --- |
| `scripts/ops-monitor.mjs` | `/usr/local/lib/wolfari-monitor/ops-monitor.mjs` | root:root 0644, thư mục 0755 |
| `deployment/wolfari-monitor.service` | `/etc/systemd/system/wolfari-monitor.service` | root:root 0644 |
| `deployment/wolfari-monitor.timer` | `/etc/systemd/system/wolfari-monitor.timer` | root:root 0644 |

3. Chạy các bước sau trong phiên quản trị. Một cảnh báo thực tế trả mã 1. Đọc kết quả trước khi bật timer.

```bash
systemd-analyze verify /etc/systemd/system/wolfari-monitor.service /etc/systemd/system/wolfari-monitor.timer
systemctl daemon-reload
systemctl start wolfari-monitor.service
journalctl -u wolfari-monitor.service --since=-10min --no-pager
```

4. Sau khi kiểm tra và chấp nhận kết quả, bật timer bằng `systemctl enable --now wolfari-monitor.timer` rồi kiểm tra `systemctl list-timers wolfari-monitor.timer`. Timer chạy lần đầu sau 5 phút kể từ boot, rồi mỗi 15 phút. Chỉ dừng lịch này khi cần bằng `systemctl disable --now wolfari-monitor.timer`. Thao tác này không dừng các ứng dụng Wolfari.

## Đọc cảnh báo

`WOLFARI_MONITOR OK` trả 0. `WOLFARI_MONITOR ALERT` trả 1, khiến service kiểm tra hiển thị failed để người trực nhận ra. Timer vẫn tiếp tục chạy. Không reset lỗi hoặc phát lại sự kiện để làm mất cảnh báo. Xem kết quả từ từng nguồn trước khi thay đổi cấu hình.

| Mã | Ý nghĩa và bước xác minh |
| --- | --- |
| `DOCTOR`, `RUNTIME`, `DISK`, `FEATURES`, `TRIP_OUTBOX`, `FINANCE_OUTBOX`, `BACKUP_SETUP`, `BACKUP_LOCAL` | Xem `wolfari-ops readiness`. Bản sao cục bộ không chứng minh đã đưa ra ngoài VPS hoặc phục hồi thành công. |
| `SERVICE_RESTART`, `SERVICE_ERRORS` | Xem `wolfari-ops status` và `wolfari-ops errors`. Số lần restart khác 0 là bộ đếm hiện tại của systemd. Mẫu lỗi chỉ xét tối đa 50 dòng cuối trong 15 phút. |
| `LOW_MEMORY` | MemAvailable còn tối đa 10% MemTotal. |
| `EMAIL_FAILED`, `EMAIL_OVERDUE` | Có email FAILED hoặc quá hạn gửi hơn 15 phút. Chỉ truy vấn trạng thái và thời gian bằng hai biểu thức EXISTS trong giao dịch chỉ đọc. |
| `RABBIT_CONSUMER`, `RABBIT_BINDING` | Kiểm tra consumer hoặc routing key của các hàng đợi tài khoản, lời mời và vòng đời theo dõi giá. Khi Trip hoặc Finance phát sự kiện, kiểm tra cả hàng đợi tương ứng. |
| `RABBIT_DLQ`, `RABBIT_BACKLOG` | Hàng đợi lỗi Automation có dữ liệu hoặc một hàng đợi Automation có ít nhất 100 bản tin sẵn sàng. |
| `*_UNAVAILABLE`, `INVALID_HOST` | Thiếu bằng chứng, lỗi hợp đồng đầu ra, quyền, môi trường hoặc timeout. Kiểm tra đúng phiên bản CLI, unit và tên container. |

Mã cảnh báo được ghi vào journal tại máy. Để nhận cảnh báo chủ động cần cấu hình một kênh nhận từ hệ thống theo dõi của người vận hành và xác nhận nhận được tín hiệu thử. Khi máy chủ mất kết nối, dùng thêm [kiểm tra từ bên ngoài](PUBLIC_MONITOR.md). Không đưa nội dung email, thông tin đăng nhập hoặc dữ liệu hàng đợi vào log.

Chạy `node --test scripts/ops-monitor.test.mjs` để kiểm thử bằng fixture, không cần quyền root hoặc kết nối tới VPS.
