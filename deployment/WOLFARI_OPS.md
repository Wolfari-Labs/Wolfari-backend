# Vận hành Wolfari trên VPS bằng `wolfari-ops`

CLI cho máy Linux AMD64 dùng Node 24, systemd, journald và Docker rootful. Không cần daemon riêng, cổng quản trị hoặc cài thêm package npm. Các lệnh chẩn đoán vẫn chạy khi ứng dụng dừng. Kết quả có thể thiếu nếu tài khoản không đọc được cấu hình, journal, Docker hoặc `/proc`.

## Cài sau khi review

Quản trị viên dùng phiên riêng. Đối chiếu năm file trong `scripts/` với đúng commit Backend đã duyệt và giữ bản đã đối chiếu trong thư mục riêng `/root/reviewed-wolfari-ops` do root quản lý. File `approved.sha256` ở đó chứa năm checksum đã xác nhận độc lập, theo tên file bên dưới. Kiểm tra trước rằng thư mục nguồn, thư mục đích, các thư mục cha và Node 24 trong PATH đều thuộc root, không phải symlink ngoài dự kiến và user ứng dụng hay user deploy không có quyền ghi. Không lấy file từ `current`, thư mục upload hay checkout có thể bị thay đổi trong lúc cài.

Chạy trong Bash với quyền root, sau khi kiểm tra các điều kiện trên. Nếu đã có bản cũ, lưu bản cũ trong thư mục riêng của quản trị viên trước khi thay.

```bash
set -eu
cd /root/reviewed-wolfari-ops
sha256sum --check --strict approved.sha256
install -d -o root -g root -m 0755 /usr/local/lib/wolfari-ops
install -o root -g root -m 0644 ops-readiness.mjs wolfari-ops.mjs cli-entrypoint.mjs config.mjs trial-health.mjs /usr/local/lib/wolfari-ops/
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
wolfari-ops readiness --json
wolfari-ops features --json
wolfari-ops backup status --json
wolfari-ops releases --json
wolfari-ops migrations --json
wolfari-ops rollback plan --json
wolfari-ops logs trip --since 1h --level warn
```

Mã thoát `0` nghĩa là đã thực hiện thành công phạm vi lệnh, `1` là có lỗi hoặc không kiểm tra được, `2` là sai cú pháp hoặc thiếu xác nhận. Ba lệnh `status`, `health`, `version` nhận `--json` ở cuối. Xem trường `ok` và từng dòng `results`. Các lệnh mặc định chỉ đọc.

| Lệnh                 | Cách đọc                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`             | Kiểm tra bảy app và Caddy qua `systemctl show`, gồm ActiveState, SubState, MainPID có trong `/proc` và NRestarts. Chỉ infra oneshot được phép `active/exited` với Result thành công và PID 0. Ba container Compose của `wolfari-production` cần running/healthy. OSRM driving của `wolfari-routing` chỉ kiểm tra running vì chưa có healthcheck. Lệnh không kết luận HTTP khỏe.                                                                                                     |
| `version`            | Hiển thị đích thật của `current`, hai SHA đầy đủ, đối chiếu tiền tố với thư mục và đọc SHA-256 archive từ `.prepared`. Đếm số app đang chạy có `/proc/<pid>/cwd` trùng bản đã chọn. Thiếu current, manifest, receipt, lệch cặp hoặc dưới 7 tiến trình trùng đều trả 1. Dùng `wolfari-ops version --expect-digest "$SHA256" --json` với digest từ lượt phát hành đã xác minh để đối chiếu receipt. Nếu bỏ qua, `digestMatch=unverified`. Không băm lại archive hoặc toàn bộ release. |
| `health`             | Đọc cổng đã cấu hình của từng app và gọi loopback, tối đa 5 giây mỗi endpoint. Kiểm tra live và ready, riêng export-worker chỉ live, gateway thêm dependencies. Lỗi kết nối, timeout, HTTP, JSON, sai service và status khác ok có mã riêng. Không in response body.                                                                                                                                                                                                                |
| `logs APP`, `errors` | Lấy tối đa 50 bản ghi gần nhất trong 15 phút, trên một app hoặc chung bảy app. `errors` lọc mức error/fatal hoặc PRIORITY 0–3 trong mẫu này. Chỉ hiện tên app từ unit, thời gian UTC của journal, mức log, mã trong danh sách và Request ID dạng UUID hợp lệ nếu có. `UNCLASSIFIED` là lỗi không có mã đã biết. Không thấy lỗi trong mẫu không chứng minh hệ thống khỏe.                                                                                                            |
| `doctor`             | Kiểm tra phiên bản, ownership/mode theo [hướng dẫn VPS](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/WOLFARI_VPS_DEPLOY.md), marker production, user/group, WorkingDirectory, ExecStart, `trial.mjs check` và kết nối HTTP qua các endpoint health. `launch=false` yêu cầu đối chiếu unit hiệu lực với [unit đã duyệt](./wolfari@.service). Đối chiếu checksum script với manifest trước khi chạy theo đường dẫn release thật.                                                                                                |
| `doctor --full`      | Chạy thêm `production-readiness.mjs` với giới hạn 120 giây sau khi xác minh cấu hình, gồm schema, danh mục, định tuyến, broker, storage và health. Nếu script thoát 0 nhưng không có thông báo hoàn tất, CLI báo lỗi.                                                                                                                                                                                                                                                               |
| `disk`               | Đọc số MiB và inode trên các filesystem chứa release, Docker, log và backup. Nhiều đường dẫn có thể cùng filesystem. Không cộng các dòng với nhau. Không quét cây dữ liệu hoặc xóa file.                                                                                                                                                                                                                                                                                            |

`.prepared` chứng minh bước chuẩn bị đã ghi receipt. Chuyển `current` và quan sát tiến trình vẫn chưa xác minh HTML, JavaScript hoặc API mà người dùng nhận bên ngoài. Vì vậy `publicServing=unverified` cho đến khi kiểm tra riêng bằng [quy trình phát hành](./README.md). Không dùng kết quả CLI thay cho smoke HTTPS.

## Đọc kết quả kiểm tra mở rộng

Các lệnh trên chỉ đọc. Các lệnh hỗ trợ `--json` trả về `{ok,results}`, mỗi dòng có `check`, `ok` và mã trạng thái nếu áp dụng. Mã thoát 1 báo có vấn đề hoặc chưa đủ bằng chứng. Mã 2 báo sai cú pháp. Kiểm tra mã từng dòng trước khi kết luận.

- `readiness` tổng hợp `doctor --full`, trạng thái dịch vụ, dung lượng và inode trống trên các filesystem release, Docker và log (cảnh báo khi còn tối đa 10%), backup cục bộ, cờ chức năng và hai outbox. Timeout SSH của lệnh này là 180 giây. Dùng `doctor --full` hoặc `status` để khoanh vùng dòng lỗi. Đây là kiểm tra theo yêu cầu, không tự phát hành hay khởi động lại dịch vụ.
- Đọc `/health/dependencies` của Trip và Finance qua loopback, giới hạn 5 giây và 8 KiB mỗi phản hồi. `FAILED` khi có sự kiện lỗi hoặc worker bật mà mất kết nối. `PENDING` khi còn sự kiện chờ, kể cả khi tắt worker. Số lượng tức thời chưa cho biết tuổi sự kiện. Nếu chỉ có `PENDING`, đối chiếu mẫu tiếp theo trước khi xử lý. `DISABLED` với hàng đợi trống cho biết worker đang tắt. Không dùng CLI để phát lại sự kiện.
- `features` chỉ đưa ra trạng thái của các cờ đã định trước trong cấu hình ứng dụng và hai cờ DSS trong bundle Web. Chỉ đọc bundle khi HTML và JS khớp SHA-256 trong manifest. `MISMATCH` báo Web bật công cụ DSS khi Backend tắt hoặc cặp Finance và Automation lệch nhau. `UNAVAILABLE` báo thiếu bằng chứng. Kiểm tra riêng hành vi sau khi thay cấu hình.
- `backup status` kiểm tra service, timer, quyền thư mục, cấu hình nhận bản mã hóa và metadata tệp UTC mới nhất theo mẫu `YYYYMMDDTHHMMSSZ.age`. `ageHours` luôn hiển thị khi đọc được tuổi bản sao hợp lệ. `confirmedOffsite=false` và `restoreVerified=false` nghĩa là chưa kiểm chứng bằng lệnh này. Đối chiếu kho ngoài VPS và biên nhận diễn tập riêng.
- `migrations` đối chiếu phiên bản và SHA-256 trong bảng `schema_migrations` của năm database với bản hiện hành qua giao dịch `READ ONLY`. `PENDING` là thiếu phiên bản cuối, `DRIFT` là lệch lịch sử. Không áp dụng SQL thay đổi dữ liệu.
- `releases` liệt kê tối đa 128 thư mục đúng mẫu cặp SHA và đọc manifest cùng biên nhận chuẩn bị. `rollback plan` kiểm tra thêm lịch sử database. `BLOCKED` khi không có bản khác cùng schema, `REVIEW_REQUIRED` khi có bản cùng schema cần xem xét. Cần xác minh lại archive, nghiệp vụ, cấu hình, backup và phương án phục hồi trước khi chuyển bản. Cả hai lệnh đều không đổi `current`.
- `logs APP` nhận `--since 15m|1h|24h` rồi `--level info|warn|error|fatal`. Có thể bỏ một trong hai. Lọc đúng mức yêu cầu sau khi lấy tối đa 50 bản ghi gần nhất trong khoảng đã chọn. Mặc định 15 phút, mọi mức.

## Sao lưu thủ công

1. Cập nhật bộ `wolfari-ops` và [CLI Windows](WINDOWS_CLI.md) từ commit đã duyệt. Kiểm tra không có job đang chạy. Giữ `wolfari-backup.service` và cấu hình `AGE_RECIPIENT` riêng trong `/etc/wolfari-backup.env` với quyền `root:root 0600`. Không đặt khóa giải mã trên VPS.
2. Nếu đã cài timer, quản trị viên chạy `systemctl disable --now wolfari-backup.timer`, xác minh timer đã dừng và bị vô hiệu hóa. Không cần cài timer trên máy chỉ sao lưu thủ công. Tệp chính sách chỉ điều khiển kiểm tra, không tự tắt timer.
3. Sau khi đối chiếu và lưu cấu hình cũ nếu có, đặt `/etc/wolfari-backup.policy` là tệp thường `root:root 0600`, không symlink hoặc hard link, đúng một dòng `MANUAL` kết thúc bằng LF. Tệp sai quyền hoặc nội dung báo `UNSAFE`. Thiếu tệp hoặc một dòng `SCHEDULED` kết thúc bằng LF giữ quy tắc cũ, yêu cầu timer chạy và báo `STALE` từ 36 giờ. Chỉ khôi phục lịch tự động khi đã duyệt gián đoạn định kỳ.
4. Chạy `wolfari-ops backup status --json` và `wolfari-ops readiness --json`. Kỳ vọng `policy=MANUAL`, `serviceReady=true`, `timerEnabled=false`. Timer đang chạy hoặc vẫn enabled gây `MISMATCH`. Tuổi bản sao không còn ngưỡng cảnh báo tự động. Monitor vẫn báo `BACKUP_SETUP` nếu cấu hình hoặc dịch vụ lỗi và `BACKUP_LOCAL` nếu thiếu bản sao, có tệp dang dở hoặc metadata không an toàn.
5. Khi chưa có bản sao, `MISSING` vẫn trả mã 1. Tạo bản đầu tiên và các bản trước thay đổi rủi ro theo [quy trình bảo trì](OPERATOR_CHANGES.md#yêu-cầu-backup-lạnh). Đối chiếu tuổi bản sao, kiểm tra lại sức khỏe hệ thống, chuyển bản sao ra ngoài VPS và diễn tập phục hồi riêng.

## Khởi động lại một app

Chỉ khi đã được phép thực hiện bảo trì, dùng `wolfari-ops restart identity --execute` để khởi động lại riêng `wolfari@identity-service.service`. Tên hợp lệ cho `logs` và `restart` gồm `gateway`, `identity`, `trip`, `travel`, `finance`, `automation`, `export`. Không nhận tên unit tùy ý, wildcard hay nhiều app.

CLI kiểm tra marker và lệnh khởi động trước, dùng khóa chung với deploy/backup rồi yêu cầu systemd restart đúng một lần, tối đa 45 giây cho yêu cầu. Sau đó CLI kiểm tra PID mới và health của app tối đa năm lượt. Nếu lệnh bị timeout, job systemd có thể còn chạy. Xem lại `status`, `health` và `errors` trước khi quyết định bước tiếp theo. Không thử restart trên production để kiểm tra công cụ.

## Kiểm thử cục bộ

Tại root Backend với Node 24 và dependency đã cài từ frozen lockfile, chạy `corepack pnpm exec vitest run scripts/wolfari-ops.test.ts`. Suite dùng fixture giả cho host, cấu hình, journal, systemd, restart, Docker và HTTP. Kiểm tra riêng trên VPS bằng các lệnh đọc được phép sau khi cài. Đối chiếu bảy PID, unit, container, cặp SHA, receipt và smoke HTTPS với bằng chứng triển khai.
