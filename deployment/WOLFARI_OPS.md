# Vận hành Wolfari trên VPS bằng `wolfari-ops`

CLI cho máy Linux AMD64 dùng Node 24, systemd, journald và Docker rootful. Không cần daemon riêng, cổng quản trị hoặc cài thêm package npm. Các lệnh chẩn đoán vẫn chạy khi ứng dụng dừng. Kết quả có thể thiếu nếu tài khoản không đọc được cấu hình, journal, Docker hoặc `/proc`.

## Cài sau khi review

Quản trị viên dùng phiên riêng. Đối chiếu bốn file trong `scripts/` với đúng commit Backend đã duyệt và giữ bản đã đối chiếu trong thư mục riêng `/root/reviewed-wolfari-ops` do root quản lý. File `approved.sha256` ở đó chứa bốn checksum đã xác nhận độc lập, theo tên file bên dưới. Kiểm tra trước rằng thư mục nguồn, thư mục đích, các thư mục cha và Node 24 trong PATH đều thuộc root, không phải symlink ngoài dự kiến và user ứng dụng hay user deploy không có quyền ghi. Không lấy file từ `current`, thư mục upload hay checkout có thể bị thay đổi trong lúc cài.

Chạy trong Bash với quyền root, sau khi kiểm tra các điều kiện trên. Nếu đã có bản cũ, lưu bản cũ trong thư mục riêng của quản trị viên trước khi thay.

```bash
set -eu
cd /root/reviewed-wolfari-ops
sha256sum --check --strict approved.sha256
install -d -o root -g root -m 0755 /usr/local/lib/wolfari-ops
install -o root -g root -m 0644 wolfari-ops.mjs cli-entrypoint.mjs config.mjs trial-health.mjs /usr/local/lib/wolfari-ops/
cat > wolfari-ops <<'SH'
#!/bin/sh
exec /usr/bin/env -i PATH=/usr/local/bin:/opt/node24/bin:/usr/bin:/bin node /usr/local/lib/wolfari-ops/wolfari-ops.mjs "$@"
SH
install -o root -g root -m 0755 wolfari-ops /usr/local/sbin/wolfari-ops
(cd /usr/local/lib/wolfari-ops && sha256sum --check --strict /root/reviewed-wolfari-ops/approved.sha256)
namei -l /usr/local/sbin/wolfari-ops /usr/local/lib/wolfari-ops/*.mjs
/usr/local/sbin/wolfari-ops --help
```

Không sửa `install-release.sh` để tự cập nhật CLI. Không cấp sudo, quyền đọc bí mật hay nhóm docker cho user deploy hoặc user ứng dụng để chạy các lệnh này. Dùng phiên quản trị để kiểm tra đầy đủ. Khi đổi hợp đồng health, tên app, unit hoặc thông báo hoàn tất readiness, review và cập nhật lại cả bộ CLI.

## Đọc trạng thái

```bash
wolfari-ops status --json
wolfari-ops version
wolfari-ops health --json
wolfari-ops logs identity
wolfari-ops errors
wolfari-ops doctor
wolfari-ops disk
```

Mã thoát `0` nghĩa là đã thực hiện thành công phạm vi lệnh, `1` là có lỗi hoặc không kiểm tra được, `2` là sai cú pháp hoặc thiếu xác nhận. Ba lệnh `status`, `health`, `version` nhận `--json` ở cuối. Xem trường `ok` và từng dòng `results`. Các lệnh mặc định chỉ đọc.

| Lệnh                 | Cách đọc                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`             | Kiểm tra bảy app và Caddy qua `systemctl show`, gồm ActiveState, SubState, MainPID có trong `/proc` và NRestarts. Chỉ infra oneshot được phép `active/exited` với Result thành công và PID 0. Ba container Compose của `wolfari-production` cần running/healthy. OSRM driving của `wolfari-routing` chỉ kiểm tra running vì chưa có healthcheck. Lệnh không kết luận HTTP khỏe.                                                                                                     |
| `version`            | Hiển thị đích thật của `current`, hai SHA đầy đủ, đối chiếu tiền tố với thư mục và đọc SHA-256 archive từ `.prepared`. Đếm số app đang chạy có `/proc/<pid>/cwd` trùng bản đã chọn. Thiếu current, manifest, receipt, lệch cặp hoặc dưới 7 tiến trình trùng đều trả 1. Dùng `wolfari-ops version --expect-digest "$SHA256" --json` với digest từ lượt phát hành đã xác minh để đối chiếu receipt. Nếu bỏ qua, `digestMatch=unverified`. Không băm lại archive hoặc toàn bộ release. |
| `health`             | Đọc cổng đã cấu hình của từng app và gọi loopback, tối đa 5 giây mỗi endpoint. Kiểm tra live và ready, riêng export-worker chỉ live, gateway thêm dependencies. Lỗi kết nối, timeout, HTTP, JSON, sai service và status khác ok có mã riêng. Không in response body.                                                                                                                                                                                                                |
| `logs APP`, `errors` | Lấy tối đa 50 bản ghi gần nhất trong 15 phút, trên một app hoặc chung bảy app. `errors` lọc mức error/fatal hoặc PRIORITY 0–3 trong mẫu này. Chỉ hiện tên app từ unit, thời gian UTC của journal, mức log, mã trong danh sách và Request ID dạng UUID hợp lệ nếu có. `UNCLASSIFIED` là lỗi không có mã đã biết. Không thấy lỗi trong mẫu không chứng minh hệ thống khỏe.                                                                                                            |
| `doctor`             | Kiểm tra phiên bản, ownership/mode theo [hướng dẫn VPS](../WOLFARI_VPS_DEPLOY.md), marker production, user/group, WorkingDirectory, ExecStart, `trial.mjs check` và kết nối HTTP qua các endpoint health. `launch=false` yêu cầu đối chiếu unit hiệu lực với [unit đã duyệt](./wolfari@.service). Đối chiếu checksum script với manifest trước khi chạy theo đường dẫn release thật.                                                                                                |
| `doctor --full`      | Chạy thêm `production-readiness.mjs` với giới hạn 120 giây sau khi xác minh cấu hình, gồm schema, danh mục, định tuyến, broker, storage và health. Nếu script thoát 0 nhưng không có thông báo hoàn tất, CLI báo lỗi.                                                                                                                                                                                                                                                               |
| `disk`               | Đọc số MiB và inode trên các filesystem chứa release, Docker, log và backup. Nhiều đường dẫn có thể cùng filesystem. Không cộng các dòng với nhau. Không quét cây dữ liệu hoặc xóa file.                                                                                                                                                                                                                                                                                            |

`.prepared` chứng minh bước chuẩn bị đã ghi receipt. Chuyển `current` và quan sát tiến trình vẫn chưa xác minh HTML, JavaScript hoặc API mà người dùng nhận bên ngoài. Vì vậy `publicServing=unverified` cho đến khi kiểm tra riêng bằng [quy trình phát hành](./README.md). Không dùng kết quả CLI thay cho smoke HTTPS.

## Khởi động lại một app

Chỉ khi đã được phép thực hiện bảo trì, dùng `wolfari-ops restart identity --execute` để khởi động lại riêng `wolfari@identity-service.service`. Tên hợp lệ cho `logs` và `restart` gồm `gateway`, `identity`, `trip`, `travel`, `finance`, `automation`, `export`. Không nhận tên unit tùy ý, wildcard hay nhiều app.

CLI kiểm tra marker và lệnh khởi động trước, dùng khóa chung với deploy/backup rồi yêu cầu systemd restart đúng một lần, tối đa 45 giây cho yêu cầu. Sau đó CLI kiểm tra PID mới và health của app tối đa năm lượt. Nếu lệnh bị timeout, job systemd có thể còn chạy. Xem lại `status`, `health` và `errors` trước khi quyết định bước tiếp theo. Không thử restart trên production để kiểm tra công cụ.

## Kiểm thử cục bộ

Tại root Backend với Node 24 và dependency đã cài từ frozen lockfile, chạy `corepack pnpm exec vitest run scripts/wolfari-ops.test.ts`. Suite dùng fixture giả cho host, cấu hình, journal, systemd, restart, Docker và HTTP. Kiểm tra riêng trên VPS bằng các lệnh đọc được phép sau khi cài. Đối chiếu bảy PID, unit, container, cặp SHA, receipt và smoke HTTPS với bằng chứng triển khai.
