# Phát hành Backend và Web-new

Trên Windows, dùng [Wolfari CLI](WINDOWS_CLI.md) từ clone đã review để chọn gói tự động. Cả hai đường phát hành đều dùng [kiểm tra cấu hình](ENVIRONMENT.md) trước khi cấp quyền và kiểm lại dưới khóa. Không cần cài thêm công cụ trên host. Khi cấu hình bắt buộc, validator hoặc mốc Git không xác minh được, dừng để đối chiếu. Không tắt kiểm tra. Công cụ quản trị lỗi thời cần cập nhật từ main đã review theo hướng dẫn Windows. Sau khi xác nhận, nếu phiên bị gián đoạn thì thực hiện đối soát và khôi phục bên dưới, không chạy lại publish.

Dùng [Paired AMD64 release](https://github.com/Wolfari-Labs/Wolfari-backend/actions/workflows/paired-release.yml) cho cả hai repo. Chỉ job `deploy` trong environment `production` được dùng SSH. Push, CI và yêu cầu từ Web chỉ tạo gói.

## Chuẩn bị một lần

Chạy lệnh từ checkout Backend sạch đã review, bằng Node 24, Python 3.11 trở lên, GitHub CLI đăng nhập đúng tài khoản và OpenSSH có host key đã xác minh. Cần quyền đọc Actions, cấu hình và tên secret, tạo dispatch và quản lý biến repo Backend. Đặt `WOLFARI_ADMIN_TARGET` dạng `admin@host.example` và `WOLFARI_ADMIN_KEY` là đường dẫn tuyệt đối tới key trong môi trường riêng ngoài Git. Không chạy công cụ từ PR, artifact hay máy runner có quyền quản trị. Không đưa key hoặc cấu hình VPS vào repo. Phiên SSH quản trị phải dùng được sudo -n python3 -I - không cần TTY. Nếu cần passphrase, nạp key trước bằng agent cục bộ. Không cấp sudo Python cho tài khoản deploy.

Giữ biến repo Backend `DEPLOY_ENABLED=false`, không đặt sẵn `DEPLOY_SESSION`. Environment chỉ cho phép nhánh main, có required reviewers, hai biến `DEPLOY_HOST`, `DEPLOY_USER` và hai secret `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`. Để tránh ghi địa chỉ máy chủ vào log công khai, dòng đầu của `DEPLOY_KNOWN_HOSTS` phải bắt đầu bằng đúng `DEPLOY_HOST` và một khoảng trắng trước loại khóa. Nếu dùng host đã băm hoặc nội dung khác, bước upload sẽ dừng. Không bỏ kiểm tra host key. Giữ cùng `VITE_GOOGLE_OAUTH_CLIENT_ID` công khai trên hai repo. Thay đổi client cần build mới. Nếu cùng cặp SHA đã được chuẩn bị, không ghi đè bằng digest khác.

Trước lần dùng đầu, quản trị viên đối chiếu bản đã duyệt và cài riêng [installer](install-release.sh), [unit](wolfari@.service) và [CLI](WOLFARI_OPS.md). Giữ bản cũ để hoàn tác thay đổi công cụ. Dùng file LF và so SHA-256 với Git blob. Installer mới kiểm tra approval sau khi lấy khóa và chỉ in biên nhận sau smoke thành công. Công cụ từ chối cấp quyền nếu checksum installer chưa khớp. Không đổi wrapper SSH, verifier, sudoers hay AppArmor. Không tự chép mã từ archive vào công cụ root.

## Một lần phát hành

1. **Chọn cặp.** Backend push main tự đóng gói. Nếu chỉ đổi Web, đợi [Web CI](https://github.com/Wolfari-Labs/Wolfari-web-new/actions/workflows/ci.yml) push main xanh rồi kiểm tra [yêu cầu đóng gói](https://github.com/Wolfari-Labs/Wolfari-web-new/actions/workflows/request-paired-package.yml). Khi chưa cấp quyền App hoặc chưa có gói, chạy `node scripts/release-ops.mjs package` một lần từ Backend. Nếu đổi cả hai, chờ hai đầu main cuối cùng rồi chọn gói khớp cả hai. Không chọn run chỉ ghi “Already packaged”. Mở link ứng viên gốc trong summary.
2. **Đọc và đối chiếu.** Lấy số run của gói thành công trong Actions. Chạy `plan` bên dưới. Kiểm tra bản đang chạy, hai SHA mới, CI push, artifact ID, hạn dùng và SHA-256 của tar. Digest ZIP do GitHub cấp dùng để kiểm lớp ngoài. Dừng khi gặp thay đổi schema ngoài phạm vi đã review, thiếu reviewer hoặc approval còn sót.
3. **Mở phiên.** Chạy `publish` cùng số run. Với [Trip V025 lên V026](WINDOWS_CLI.md#riêng-lần-nâng-trip-v025-lên-v026), xem rủi ro phục hồi và gõ `MIGRATE V026` khi đã chấp thuận bảo trì. Chỉ nhập `PUBLISH` sau khi đồng ý đúng cặp và digest hiển thị. Giữ terminal mở. CLI dành một số thứ tự workflow cho tài khoản, phiên, SHA và artifact, bật công tắc, dispatch rồi đợi đúng job. Marker rỗng root 0600 có thuộc tính phiên riêng chỉ được tạo khi job chờ duyệt. Hệ thống file cần hỗ trợ user xattr. Riêng V026, CLI kiểm tra lại bản gốc, hai danh sách checksum migration và bảng thật dưới khóa, tạo quyền migration trước quyền cài đặt cho cùng digest. Đóng phiên hoặc `recover` thu hồi cả hai quyền của đúng phiên.
4. **Duyệt trên GitHub.** Chờ CLI hiện hướng dẫn duyệt, mở đúng link rồi chọn **Review deployments → production → Approve and deploy** trong 15 phút. Không duyệt sớm. Job kiểm tra lại hai đầu main, CI và artifact, sau đó SFTP và cài dưới khóa. Đổi bản có một khoảng gián đoạn khi dừng và khởi động bảy app. Cùng bản đang chạy chỉ smoke.
5. **Nghiệm thu.** Đợi workflow kết thúc và CLI báo `Closed. DEPLOY_ENABLED=false`. Kiểm tra phiên bản, PID, health và [checklist](PAIRED_RELEASE.md#nghiệm-thu-production). Kiểm tra callback, asset, CSRF 401 JSON và health công khai 404. Không gọi nhà cung cấp thật chỉ để thử deploy.

PowerShell 5.1 trong thư mục Backend

```powershell
# Chỉ đọc. Dry-run không tạo workflow hay dùng SSH.
node scripts/release-ops.mjs package --dry-run
$Run = Read-Host 'Candidate run ID'
node scripts/release-ops.mjs plan --run-id $Run
if ($LASTEXITCODE -ne 0) { throw 'Preflight failed' }

# Có thay đổi GitHub và VPS sau khi xác nhận
node scripts/release-ops.mjs publish --run-id $Run
```

Bash trong phiên quản trị trên VPS, chỉ đọc

```bash
wolfari-ops version
wolfari-ops status
wolfari-ops health
wolfari-ops errors
wolfari-ops logs identity
wolfari-ops doctor
wolfari-ops disk
```

## Nghiệm thu production

- Đối chiếu SHA Backend và Web, biên nhận phát hành và trạng thái đóng phiên. Kiểm tra `wolfari status` và `wolfari health`.
- Xác minh HTTPS, asset và callback trên đúng tên miền. Kiểm tra endpoint yêu cầu đăng nhập trả 401 cho khách và đường dẫn health công khai vẫn bị chặn.
- Dùng tài khoản kiểm thử được phép để kiểm tra đăng nhập, mở chuyến đi, bản đồ và quỹ. Ghi lại thời gian, cặp SHA, kết quả và lỗi đã che dữ liệu riêng tư.
- Ghi `NOT RUN` cho các phép thử chưa thực hiện, kể cả OAuth, email thật, thông báo trên thiết bị hoặc khôi phục dữ liệu. Khi có lỗi, đối chiếu trạng thái thực trước khi thử lại.

## Khi có lỗi

- **CI hoặc gói.** Kiểm tra workflow, sự kiện push và cả hai SHA. Gói cũ không có `candidate.json`, hết hạn, sai attempt hay sai digest đều bị từ chối. Chỉ khi có lý do đóng gói lại mới dùng `node scripts/release-ops.mjs package --rebuild`. Không dùng lại một run promote. Có push xen vào thì xem lại diff và chọn đúng gói.
- **Hết giờ hoặc mất kết nối.** Từ chối hoặc hủy đúng run đang đợi duyệt. Nếu installer có thể đang chạy, chờ trạng thái cuối và kiểm tra khóa trước. Chạy `node scripts/release-ops.mjs recover` từ máy khởi tạo để thu hồi marker đúng phiên và đóng công tắc. Lệnh có thay đổi trạng thái, không cấp thêm quyền. Biên nhận phiên nằm ngoài Git tại `%LOCALAPPDATA%\wolfari\release-window.json` trên Windows. Giữ file này đến khi đóng xong. Mất kết nối không tự hủy job đã xếp hàng. Khi không xác định được chủ phiên, đối chiếu với người vận hành trước khi can thiệp.
- **SSH, installer hoặc smoke.** Đối chiếu host key qua kênh độc lập. Nếu thiếu biên nhận cuối, kiểm tra `current`, `.prepared`, PID và health trước mọi hành động. Không retry, tự đổi symlink, xóa bản cũ hay cấp quyền migration. Giữ nguyên cách khôi phục khi schema tương thích trong [hướng dẫn VPS](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/WOLFARI_VPS_DEPLOY.md).
- **Một service lỗi.** Xem [mã lỗi và giới hạn](WOLFARI_OPS.md). Chỉ khi đã xác định nguyên nhân và được phép gây gián đoạn cho Identity mới dùng `wolfari-ops restart identity --execute`. Lệnh này thay đổi production.
