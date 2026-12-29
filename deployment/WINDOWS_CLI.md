# Wolfari trên Windows PowerShell 5.1

## Sau lần sửa lỗi tiếp theo

1. Merge phần đã review. Push lên main chỉ kiểm thử và yêu cầu đóng gói. Nếu chỉ đổi Web, đợi cả Web CI và yêu cầu tạo gói Backend. Khi thay đổi chỉ liên quan công cụ local hoặc tài liệu, không cần deploy để thử lệnh.
2. Mở **Windows PowerShell 5.1** ở thư mục bất kỳ. Dùng `wolfari plan` để xem trước nếu cần. Khi đã quyết định phát hành, chạy một lệnh.

```powershell
wolfari deploy
```

3. Đối chiếu bản đang chạy, hai đầu main, CI, package, attempt, artifact, hạn dùng, SHA-256 ZIP và tar, cấu hình 06, migration, trạng thái máy chủ và phiên. Tại lời nhắc của P0, chỉ gõ `PUBLISH` khi chấp nhận **đúng cặp và digest vừa trình**. Sau năm phút phải xem lại kế hoạch. Bỏ trống hoặc Ctrl+C trước khi xác nhận để hủy.
4. Giữ terminal mở. Chờ dòng **Review deployments**. Chọn **production → Approve and deploy** trong 15 phút trên trang GitHub được mở. Nếu trình duyệt lỗi, mở đường dẫn CLI vừa in. Dùng `wolfari deploy --no-browser` từ đầu nếu chỉ muốn nhận link. Không duyệt ở dòng Preflight.
5. Chờ báo đóng quyền, kiểm tra cặp SHA, receipt và health. Đối chiếu thêm `wolfari status`, HTTPS, asset và API theo [checklist](PAIRED_RELEASE.md#nghiệm-thu-production). Nếu bị gián đoạn, đọc mục khôi phục bên dưới trước mọi lần thử tiếp theo.

**Package** là run đóng gói. **Promote** là run triển khai, có ID khác. Chỉ link promote trong thông báo yêu cầu duyệt mới dùng cho production. Không cần nhập SHA, ID hay tải ZIP khi vận hành bình thường. CLI không tự phê duyệt, đóng gói lại hoặc sửa cấu hình.

### Nâng bộ 59 migration lên 65

Chỉ dùng chuỗi migration nối tiếp của nhánh phát hành. Năm file V001 gộp dành cho máy cài mới sẽ bị từ chối. Bản phát hành ghép Backend với Web-new, giữ giao diện quản trị tắt và không nhập dữ liệu địa điểm hay ảnh từ máy dev.

| Dịch vụ    | Trước | Sau  | Tác động                                                                                          |
| ---------- | ----- | ---- | ------------------------------------------------------------------------------------------------- |
| Identity   | V003  | V003 | Giữ nguyên                                                                                        |
| Trip       | V026  | V027 | Thêm bảng điểm đến nháp                                                                           |
| Travel     | V010  | V013 | Thêm bảng lọc POI, giờ mở cửa, nhật ký vận hành và mặc định nhà cung cấp                          |
| Finance    | V009  | V010 | Thay ràng buộc duy nhất của khoản góp bằng index có điều kiện, thêm liên kết cấp lại và người ứng |
| Automation | V011  | V012 | Thêm cấu hình nhà cung cấp và nhật ký vận hành                                                    |

1. Kiểm tra cặp SHA đã review, CI và gói của hai đầu main. Chạy `python -I deployment/test-forward-65.py` với image PostgreSQL 17 đã có trên máy. Bài thử dùng container riêng không có mạng, kiểm tra sáu lần rollback, dữ liệu mẫu và checksum. Chạy `python3 -I deployment/test-release-window.py` trên Linux và `node --test scripts/release-ops.test.mjs`.
2. Cập nhật launcher từ bản đã review. Chạy `wolfari plan` ở chế độ chỉ đọc. Kiểm tra đúng bộ 59 → 65, bản nguồn, checksum, hai SHA, digest tar, cấu hình và sức khỏe. Mọi sai lệch phải được điều tra trước khi tiếp tục. Phiên chỉ được mở từ đúng bản đang chạy đã ghim. Không sửa lịch sử migration.
3. Chờ duyệt lịch bảo trì. Trước khi nâng cấp, ngăn ghi mới, đối chiếu outbox, chụp bản sao mã hóa tại mốc bảo trì và kiểm tra phục hồi riêng theo [hướng dẫn VPS](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/WOLFARI_VPS_DEPLOY.md). Giữ bản phát hành nguồn và cấu hình tương ứng. Việc sao lưu có thể làm gián đoạn dịch vụ. Dừng nếu chưa xác nhận được khả năng phục hồi.
4. Chạy lại kế hoạch với đúng gói. Chỉ sau khi duyệt mới dùng `wolfari deploy`, xác nhận `MIGRATE 59 TO 65` rồi `PUBLISH`, sau đó duyệt environment production của đúng phiên trên GitHub. Installer dừng các dịch vụ ghi trước khi nâng. Mỗi file có transaction riêng, cả bốn DB không cùng một transaction.
5. Nếu lỗi sau khi bắt đầu ghi, giữ các dịch vụ ghi dừng. Đối chiếu receipt từng DB, link current, bản prepared và nhật ký. Đóng quyền đúng phiên. Không tự chạy lại SQL hay trỏ về binary cũ. Phục hồi đồng bộ từ cùng mốc vào môi trường cách ly, kiểm tra đủ 59 receipt và dữ liệu trước khi chuyển lại theo kế hoạch phục hồi đã duyệt.
6. Sau thành công, xác minh quyền đã đóng, đúng hai SHA, 65 receipt, health, readiness, outbox, HTTPS và asset. Kiểm tra đọc chuyến, quỹ, địa điểm và cài đặt thông báo trước khi mở lại lưu lượng.

### Nâng bộ 65 migration lên 66

Chỉ thêm Travel V014 (bảng `poi_planning`, người duyệt release và nguồn giờ `team`). Các bước giống bộ 59 lên 65, với câu xác nhận `MIGRATE 65 TO 66` và 66 receipt sau khi xong. V014 không đổi dòng nào đang có. Trước khi chạy:

1. `RELEASE_65` trong `release-window.py` ghim digest của bản phát hành ghép ngày 24/12/2026. Nếu sau đó đã phát hành một bản không đổi schema, đọc digest đang chạy bằng `wolfari plan`, review rồi ghim lại; sai digest thì phiên dừng ở `SCHEMA_CHANGED`.
2. Chạy `python -I deployment/test-forward-66.py`, `python3 -I deployment/test-release-window.py` (Linux) và `node --test scripts/release-ops.test.mjs`.
3. Readiness của Travel yêu cầu V014 nên migration phải xong trước khi mở lưu lượng. Dữ liệu địa điểm được dựng và bật riêng sau đó, xem [tuyển chọn điểm du lịch](../docs/architecture/poi-curation.md#phát-hành-lên-production).

### Nâng bộ 66 migration lên 67

Đợt này chỉ thêm Identity V004. Cột `refresh_sessions.device_label` cho phép NULL để giữ nguyên phiên cũ. Không có đường nâng trực tiếp từ 65 lên 67.

1. Đối chiếu SHA, digest gói đã cài, receipt và các checksum bằng `wolfari version`, `wolfari migrations` và hồ sơ phát hành 66. `RELEASE_66` ghim SHA-256 của tar từ [lần phát hành DSS 52159897567](https://github.com/Wolfari-Labs/Wolfari-backend/actions/runs/52159897567) đã cài ngày 28/12/2026. Nếu bản đang chạy khác, dừng và rà soát lại toàn bộ cặp trước khi cập nhật pin. Không dùng digest ZIP hoặc gói đích để xác nhận nguồn.
2. Dùng PostgreSQL 17 cách ly và chạy `python -I deployment/test-forward-67.py`, `python3 -I deployment/test-release-window.py` trên Linux và `node --test scripts/release-ops.test.mjs`. Cập nhật launcher từ commit đã duyệt. Đối chiếu bản dự kiến bằng `wolfari plan`.
3. Xác nhận bản sao lưu đồng bộ và khả năng phục hồi trên môi trường cách ly. Chỉ trong cửa sổ bảo trì đã duyệt, xác nhận riêng `MIGRATE 66 TO 67`, `PUBLISH` và duyệt đúng phiên production trên GitHub. Giữ push tắt.
4. Kiểm tra 67 receipt (4 Identity, 27 Trip, 14 Travel, 10 Finance, 12 Automation), health, Web và Admin cũ, đăng nhập, xoay refresh token và thu hồi đúng một phiên thử. Sau đó mới cập nhật Admin độc lập. Nếu lỗi sau khi ghi, giữ dịch vụ ghi dừng và áp dụng quy trình phục hồi đồng bộ ở trên.

### Riêng lần nâng Trip V025 lên V026

Sau khi merge bản sửa CLI, chờ CI và gói mới cho đúng hai đầu main. [Cập nhật launcher](#cập-nhật-và-gỡ) từ clone sạch của commit đã review. Chạy `wolfari plan` và kiểm tra dòng `Trip V025 -> V026 (selected_locations.position)`. Lệnh này chỉ đọc. `SCHEMA_CHANGED` vẫn chặn mọi thay đổi schema ngoài các đợt đã ghim. `TRIP_SCHEMA_DRIFT` yêu cầu kiểm tra lịch sử và cấu trúc bảng thực tế.

Chọn thời gian bảo trì. `wolfari deploy` yêu cầu nhập riêng `MIGRATE V026` rồi `PUBLISH` trước khi chờ duyệt production trên GitHub. Installer thực thi migration khi đã dừng dịch vụ ghi. Các điểm cũ giữ giá trị `NULL` cho đến khi người dùng sắp xếp. Không chạy SQL thủ công. Các lần phát hành cùng schema chỉ cần `PUBLISH` và duyệt GitHub.

**Rủi ro phục hồi.** CLI không tạo backup. Khuyến nghị [sao lưu và thử phục hồi](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/WOLFARI_VPS_DEPLOY.md) trước bảo trì. Nếu bỏ qua, không có bản sao mới để phục hồi dữ liệu. Lỗi SQL trước COMMIT sẽ hoàn tác giao dịch V026. Sau COMMIT, lỗi khởi động hoặc smoke có thể giữ dịch vụ ghi ở trạng thái dừng. Giữ bảo trì, đối chiếu lịch sử, journal và biên nhận trước khi sửa tiếp. Không tự đổi symlink về bản cũ hoặc chạy lại deploy.

## Cài lần đầu

Dùng Windows x64 với .NET Framework 4.x có `csc.exe`, Node 24, Git, GitHub CLI đã đăng nhập đúng tài khoản, Python 3.11+ và Windows OpenSSH. Xác nhận quyền, cấu hình GitHub và host key theo [quy trình P0](./PAIRED_RELEASE.md). Không chấp nhận host key mới chỉ vì công cụ báo lỗi. Không dùng khóa GitHub App, tệp OAuth hay PAT mới.

Dùng một clone Backend riêng, ổ cố định, đường dẫn đầy đủ, không qua junction hoặc ổ ánh xạ. Không cài dependency vào clone này. Không dùng checkout đang phát triển, worktree tạm, PR hoặc file tải từ artifact. Chỉ thực hiện sau merge và khi đã đối chiếu commit main được review. Có thể dùng lại biến `$Reviewed` từ bước đối chiếu main. Ví dụ dưới đây tạo **clone mới** cạnh thư mục launcher và dừng nếu thư mục đã tồn tại.

```powershell
Get-Command wolfari -All -ErrorAction SilentlyContinue
Get-Command node.exe, git.exe, gh.exe, python.exe, ssh.exe -CommandType Application |
    Select-Object Name, Source
$Reviewed = Read-Host 'Full reviewed Backend main SHA'
if ($Reviewed -cnotmatch '^[0-9a-f]{40}$') { throw 'Invalid commit' }
$Admin = Join-Path $env:LOCALAPPDATA ("Wolfari-operator-" + $Reviewed)
if (Test-Path -LiteralPath $Admin) { throw 'Use the existing reviewed clone or a new directory' }
git clone --config core.autocrlf=false --no-checkout --single-branch --branch main https://github.com/Wolfari-Labs/Wolfari-backend.git $Admin
if ($LASTEXITCODE -ne 0) { throw 'Clone failed' }
$Main = git -C $Admin rev-parse refs/remotes/origin/main
if ($LASTEXITCODE -ne 0 -or $Main -cne $Reviewed) { throw 'Review the latest main first' }
git -C $Admin checkout --detach $Reviewed
if ($LASTEXITCODE -ne 0) { throw 'Checkout failed' }
$Installer = Join-Path $Admin 'scripts\install-wolfari.ps1'
& $Installer -Action Install -ReviewedCommit $Reviewed
```

Kiểm tra các dòng `Get-Command` trước khi tiếp tục. Dừng nếu đã có lệnh `wolfari` khác. Khi cần chọn executable cụ thể, truyền đường dẫn tuyệt đối qua `-Node`, `-Git`, `-Gh`, `-Ssh` và `-Python`. Nếu ExecutionPolicy hiện tại không cho chạy script, dừng và đối chiếu chính sách máy. Installer không đổi chính sách, profile hay PATH hệ thống.

Installer kiểm tra nội dung các tệp công cụ theo Git, tạo `%LOCALAPPDATA%\Wolfari\bin\wolfari.exe`, lưu biên nhận `launcher.json` và dùng `Wolfari\tmp` cho dữ liệu tạm. Chỉ thêm thư mục bin khi còn thiếu trong PATH của user, giữ nguyên chuỗi chưa mở rộng, thứ tự và kiểu dữ liệu. Mở **terminal mới** từ Start. Nếu môi trường cha chưa nạp lại thay đổi, đóng ứng dụng terminal rồi mở lại hoặc đăng xuất và đăng nhập lại.

```powershell
$PSVersionTable.PSVersion
Get-Command wolfari -All | Select-Object CommandType, Source
wolfari --help
```

Chỉ tiếp tục khi lệnh trỏ đúng `wolfari.exe` vừa cài. Launcher ghim đường dẫn tool, SHA đã review và SHA-256 của mã được dùng. Mỗi lần chạy đều kiểm tra lại, từ chối clone bẩn, tệp bị đổi và binary trùng tên. Tiến trình con chạy tại clone đã xác minh, dùng danh sách PATH cố định và bỏ các biến chèn mã như `NODE_OPTIONS`, `GIT_DIR`, `GH_TOKEN`. Không tải mã mới khi chạy lệnh.

### Tham chiếu quản trị

Dùng cả hai biến môi trường riêng `WOLFARI_ADMIN_TARGET` và `WOLFARI_ADMIN_KEY` đã có theo P0. Nếu không đặt cả hai, launcher có thể đọc `%LOCALAPPDATA%\Wolfari\admin.json` do quản trị viên tạo ngoài Git. Ví dụ giả, cần thay bằng tham chiếu đã xác minh tại máy.

```json
{ "target": "admin@host.example", "key": "C:\\private\\existing-ssh-key" }
```

Tệp chỉ chứa đích SSH và đường dẫn tuyệt đối đến khóa. Hạn chế quyền đọc, không đưa địa chỉ thật vào báo cáo. Không chép nội dung khóa vào đó. Chỉ OpenSSH dùng khóa. Dùng known_hosts mặc định đã pin, SSH BatchMode và StrictHostKeyChecking. Khóa cần passphrase phải được nạp trước vào agent. Không thay đổi ACL bằng installer. `gh` dùng phiên sẵn có trên github.com.

## Lệnh và mã thoát

| Lệnh                            | Phạm vi                                                                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wolfari plan`                  | Chỉ đọc. Xem trạng thái hiện tại, hai đầu main, CI và gói chính thức. Khi có gói hợp lệ, chạy plan chung với P0, bao gồm kiểm tra cấu hình 06, schema và host.                          |
| `wolfari deploy [--no-browser]` | Đợi CI và package tối đa khoảng 15 phút. Xác nhận trong terminal và duyệt GitHub. Riêng Trip V026 cần xác nhận migration trước PUBLISH.                                                 |
| `wolfari status`                | Trạng thái bảy app, infra, Caddy và container. Dòng FAIL hoặc UNAVAILABLE cần kiểm tra riêng.                                                                                           |
| `wolfari version`               | So sánh cặp SHA đang chạy với main. Kết quả UP_TO_DATE, WEB_CHANGED, BACKEND_CHANGED, BOTH_CHANGED hoặc UNKNOWN. Receipt hiện diện chưa chứng minh URL công khai đang phục vụ đúng bản. |
| `wolfari health`                | Đếm từng endpoint theo app, gồm live, ready và dependencies theo hợp đồng thực.                                                                                                         |
| `wolfari logs identity`         | Lấy mẫu của một app. Dùng gateway, identity, trip, travel, finance, automation, export hoặc tên app đầy đủ.                                                                             |
| `wolfari errors`                | Mẫu lỗi đã lọc của cả bảy app. Giới hạn 50 bản ghi journal cuối trong 15 phút trước khi lọc, có thể thiếu dòng cũ hơn.                                                                  |
| `wolfari doctor`                | Chẩn đoán nhanh bằng P0 và thông tin Node. Không chạy readiness đầy đủ hoặc gọi provider.                                                                                               |

### Kiểm tra khi chuẩn bị phát hành

Xem [so sánh bản phát hành và quản lý cấu hình](OPERATOR_CHANGES.md) cho `wolfari diff`, `wolfari config diff` và điều kiện dùng `wolfari backup create`. Lệnh tạo backup yêu cầu chấp thuận gián đoạn riêng.

Cập nhật [bộ CLI Linux đã review](WOLFARI_OPS.md) trên VPS trước khi dùng các lệnh mới. Các lệnh sau chỉ đọc. Dùng `doctor` để kiểm tra nhanh và `readiness` để xem nhóm kiểm tra mở rộng trước và sau phát hành.

```powershell
wolfari readiness
wolfari features
wolfari backup status
wolfari migrations
wolfari releases
wolfari rollback plan
wolfari logs trip --since 1h --level warn
```

`readiness` kiểm tra thêm database, routing, storage, broker, outbox Trip và Finance, dung lượng, backup cục bộ cùng cờ chức năng. `PENDING` phản ánh số sự kiện đang chờ tại thời điểm lấy mẫu. `DISABLED` phân biệt worker chủ động tắt với lỗi. Khi dữ liệu hoặc bằng chứng thiếu, kiểm tra dòng `UNAVAILABLE`. `features` đối chiếu cấu hình Backend và hai cờ DSS trong bundle đã cài. `backup status` chỉ xác nhận metadata cục bộ. Cần kiểm tra riêng bản lưu ngoài VPS và kết quả phục hồi.

`migrations` so sánh lịch sử trên năm database với manifest đang chạy. `releases` liệt kê cặp SHA và tình trạng schema. `rollback plan` trả `REVIEW_REQUIRED` nếu có bản khác cùng schema và `BLOCKED` nếu không có. Không tự đổi bản. Xem [phạm vi kiểm tra và mã kết quả](WOLFARI_OPS.md#đọc-kết-quả-kiểm-tra-mở-rộng) trước khi quyết định phục hồi.

Có thể chọn `--since 15m|1h|24h`, `--level info|warn|error|fatal` hoặc cả hai theo thứ tự trên cho `logs APP`. Lệnh vẫn lấy tối đa 50 bản ghi trước khi lọc.

Không đối số hoặc `--help` hiện trợ giúp. `$LASTEXITCODE` bằng 0 khi có kết quả thành công theo phạm vi lệnh, 1 khi thiếu bằng chứng, đang chờ, lỗi kết nối, từ chối hoặc chưa xác minh xong, 2 khi dùng sai cú pháp. `version` trả 0 cả khi có cập nhật và đã xác định được hai đầu main. Không suy ra PASS chỉ từ mã 0 của một tiến trình con.

Ví dụ minh họa đã rút gọn, không phải bằng chứng production.

```text
WEB_CHANGED
PENDING: waiting for push CI or the current package.
Promote 89 completed. Window closed. DEPLOY_ENABLED=false.
health 14/14
```

## Cập nhật và gỡ

Khi công cụ không còn khớp main, tạo **clone mới** bằng các lệnh cài ở trên đến hết bước đặt `$Installer`. Thay lệnh Install bằng lệnh dưới đây và kiểm tra `wolfari --help` cùng `wolfari plan` trong terminal mới. Không tự pull, reset hoặc xóa clone cũ.

```powershell
& $Installer -Action Update -ReviewedCommit $Reviewed
```

Muốn gỡ, dùng installer đã review. Gỡ chỉ xóa executable và biên nhận đúng chủ sở hữu, cùng mục PATH do chính installer thêm. Giữ lại clone, cấu hình, tệp phiên và các thư mục riêng.

```powershell
& $Installer -Action Uninstall
```

## Khi bị chặn hoặc gián đoạn

- **PENDING, MISSING, FAILED hoặc ứng viên mơ hồ.** Xem push CI của cả hai repo và workflow paired-release. Không lấy gói xanh cũ hơn, không chọn dòng Already packaged làm ứng viên. Chờ đúng lần đóng gói rồi chạy lại `plan`. Nếu cần tạo gói riêng, theo [quy trình P0](./PAIRED_RELEASE.md).
- **Thiếu xác minh hoặc có drift.** Đối chiếu tài khoản `gh`, hạn mức GitHub, pin host, quyền đọc, commit công cụ và cấu hình bắt buộc. Sai SHA, schema, digest, phiên đang mở hoặc có migration đều phải xử lý trước khi xác nhận lại.
- **Đã xác nhận hoặc chưa rõ kết quả.** Không lặp lại deploy. Xem đúng run promote trong Actions. Nếu đang chờ duyệt và cần hủy, từ chối đúng run. Khi installer có thể đang chạy, chờ đến trạng thái cuối. Ctrl+C không đảm bảo GitHub đã dừng.
- **Chưa xác nhận đóng quyền.** Giữ `%LOCALAPPDATA%\wolfari\release-window.json`. Xác minh chủ phiên, workflow và khóa. Chỉ trên máy khởi tạo và sau khi xác nhận installer đã dừng, dùng hai biến P0 trong phiên quản trị riêng rồi chạy `node scripts/release-ops.mjs recover` tại clone đã review. Lệnh recover thay đổi trạng thái. Không tự sửa biến GitHub, marker hay journal. Xem [cách xử lý lỗi P0](./PAIRED_RELEASE.md#khi-có-lỗi).
- **Đã đóng quyền nhưng chưa xác nhận ứng dụng.** Chạy `wolfari version`, `wolfari status`, `wolfari health`, `wolfari errors` và kiểm tra HTTPS riêng. Không tự rollback database hoặc chạy lại publish.

## Kiểm thử cô lập

Chạy tại Backend bằng Node 24. Suite thứ hai chỉ chạy trên Windows, dùng tiến trình PowerShell 5.1 mới, thư mục và PATH tạm, commit Git thật trong repo fixture, cùng các tệp thực thi giả cho GitHub CLI, OpenSSH và Python. Không cần đăng nhập, không cập nhật PATH user và không cấp quyền production. Nếu TEMP là đường dẫn ngắn 8.3, trong phiên thử riêng hãy đặt TEMP và TMP tới thư mục tạm có đường dẫn đầy đủ.

```powershell
node --test scripts/wolfari-cli.test.mjs
node --test scripts/wolfari-cli-windows.test.mjs
```
