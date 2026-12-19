# Triển khai Wolfari trên một VPS AMD64

Chỉ áp dụng cho Web-new và Backend tại `https://wolfari.thepiece.io.vn`, API cùng nguồn ở `/api/v1`. Quy trình này dành cho người vận hành sau khi được phép triển khai. Push lên main chỉ tạo bản ứng viên. Giữ `DEPLOY_ENABLED` trống hoặc `false` trong thời gian chuẩn bị.

## 1. VPS · Kiểm kê trước khi thay đổi

Theo người vận hành, máy đã tạo ở OCI ap-singapore-1, VM.Standard.E5.Flex, AMD EPYC 9J14, 4 OCPU / 8 vCPU, RAM 24 GB, swap 4 GB, boot volume 150 GB, Ubuntu 24.04.5 LTS x86_64. Chưa có container, volume, DB hay release Wolfari. Các thư mục quản trị bên dưới đã tạo trừ `incoming`. Xác nhận lại trực tiếp trước khi ghi. Đo tải khi chạy OSRM, nhập POI, tạo PDF và sao lưu.

Phiên bản máy do người vận hành cung cấp gồm Docker Engine 29.10.2, Compose 5.8.1, Buildx 0.39.1, Node 24.24.0, npm 11.21.3, Corepack 0.37.0, pnpm 10.34.5, Caddy 2.11.9, Python 3.12.3 và age 1.1.1. Đặc biệt cần kiểm tra **MinIO Client** `mc` cho Linux AMD64 và đối chiếu checksum bản được duyệt. Gói cùng tên Midnight Commander không thực hiện được provisioning. Cần kết nối tải gói đã ghim, image, mã nguồn MinIO và extension postgres của DuckDB.

~~~bash
uname -sm
export PATH=/usr/local/bin:/opt/node24/bin:/usr/bin:/bin
command -v node corepack python3 docker caddy age curl tar flock sha256sum
readlink -f /usr/local/bin/node /usr/local/bin/corepack
node -p 'process.platform + "/" + process.arch + " " + process.version'
corepack --version
corepack pnpm --version
sudo docker version
sudo docker compose version
sudo docker buildx version
sudo docker info --format '{{.OSType}}/{{.Architecture}}'
python3 --version
caddy version
age --version
mc --version
free -h
df -h
sudo ss -lntup
sudo docker context show
sudo docker ps -a
sudo docker volume ls
sudo systemctl list-unit-files 'wolfari*'
sudo stat -c '%U:%G %a %N' /srv /srv/wolfari /srv/wolfari/{bin,releases,shared,data} \
  /etc/wolfari-release /etc/wolfari-release/{approved,migrations}
getent passwd wolfari wolfari-deploy
~~~

Yêu cầu Linux x86_64, Node linux/x64 v24, Docker Linux x86_64 và PATH do root kiểm soát. Dừng nếu có xung đột dịch vụ, dữ liệu, quyền, symlink hoặc cổng. Không dùng reset, prune hay ghi đè. Chỉ dùng Docker rootful trên máy đích. Cài Docker Engine và Compose plugin, Node 24 cùng Corepack trong PATH của systemd, Python 3.12, Caddy hỗ trợ trusted_proxies_strict, MinIO Client `mc`, age, curl, tar, flock và công cụ quản trị hệ thống. Kiểm tra chữ ký và kiến trúc của các gói, cho phép lấy dependency theo lockfile. Không cấp nhóm docker cho tài khoản ứng dụng hay tài khoản tải bản phát hành.

Tạo tài khoản dịch vụ hệ thống `wolfari` không đăng nhập và một tài khoản SSH riêng cho Actions, ví dụ `wolfari-deploy`. Chỉ cho tài khoản SSH ghi vào `incoming`, cấp sudo không tương tác duy nhất cho entrypoint đã kiểm duyệt. Khóa SSH không có quyền shell root, chuyển tiếp cổng hay sửa file đã chuẩn bị. Giới hạn SSH từ mạng quản trị và đường ra của runner được duyệt. Kiểm tra chính sách mạng của OCI và máy chủ trước khi mở cổng.

## 2. Windows và GitHub · Chuẩn bị cặp bản phát hành

**Windows** — Kiểm tra diff, không đưa `.local`, `.env`, cache, `node_modules`, graph hay output Windows vào Git. Sau khi được phép, đưa Web-new lên main trước, đợi **CI** thành công rồi đưa Backend lên main. Nếu bảo vệ nhánh yêu cầu PR, dùng PR theo cùng thứ tự. Chỉ thay đổi Web-new sẽ không kích hoạt đóng gói Backend. Có thể chạy thủ công trên main với `deploy` bỏ chọn.

**GitHub** — Push Backend main kích hoạt **Paired AMD64 release**. Job `package` trên `ubuntu-24.04` kiểm tra kernel x86_64, Node 24 x64, cài riêng hai lockfile với pnpm 10.34.5 và 12.18.0. Web dùng `VITE_DATA_MODE=api` và `VITE_REQUIRE_VERIFIED_EMAIL=true`. Sau smoke test cô lập, exporter dùng `--prebuilt --platform linux/amd64`, tạo manifest `paired-prebuilt-v2`. Job xác minh từng file và thử cài Backend từ gói với lifecycle scripts bị tắt. Cần quyền đọc checkout, lịch sử CI cả hai repo và quy tắc Environment. Nếu thiếu quyền hãy dừng để kiểm tra quyền truy cập.

Trong Backend, kiểm tra **Contracts and foundation** và **CI** của Web-new trên đúng hai SHA main. Tải artifact `paired-amd64` của **Paired AMD64 release**, giải nén lớp ZIP để lấy `release.tar.gz`. Lưu hai SHA đầy đủ và SHA-256 từ phần tóm tắt của cùng lượt chạy. Xác minh độc lập rồi lưu trữ riêng vì artifact trên Actions chỉ giữ 7 ngày. Không gửi khóa, dữ liệu POI riêng, graph, bản sao DB hoặc .env qua artifact.

**Windows** — Từ thư mục đã giải nén artifact, đối chiếu SHA-256 của tar, khác với digest lớp ZIP. Chỉ chuyển sau khi người quản trị đã thiết lập tài khoản, host key và `incoming`. Gán `$Digest` từ summary và `$Target` là đích SSH đã xác minh. Dừng nếu đích đã có tệp chưa kiểm tra.

~~~powershell
if ($Digest -cnotmatch '^[0-9a-f]{64}$' -or (Get-FileHash -Algorithm SHA256 .\release.tar.gz).Hash -ne $Digest) { throw 'Sai SHA-256' }
scp -o StrictHostKeyChecking=yes .\release.tar.gz "wolfari-deploy@${Target}:/srv/wolfari/incoming/$Digest.tar.gz"
~~~

### VPS · Công cụ quản trị và chuẩn bị lần đầu

Dùng Bash với quyền root cho các bước quản trị dưới đây. Từ checkout Backend đã duyệt và đối chiếu SHA, cài hai chương trình tin cậy trước khi cho phép tài khoản SSH tải tệp. Không chạy chương trình do tài khoản tải lên tự cung cấp.

~~~bash
set -euo pipefail
export PATH=/usr/local/bin:/opt/node24/bin:/usr/bin:/bin
# Chỉ trên máy mới, sau khi kiểm tra tên tài khoản, nhóm và thư mục.
getent passwd wolfari >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin wolfari
getent passwd wolfari-deploy >/dev/null || useradd --create-home --user-group --shell /bin/bash wolfari-deploy
id wolfari
id wolfari-deploy
# /srv/wolfari và bin, releases, shared, data do root quản lý, mode 0755.
# /etc/wolfari-release và approved, migrations do root quản lý, mode 0700.
test ! -e /srv/wolfari/incoming && test ! -L /srv/wolfari/incoming || exit 1
install -d -o wolfari-deploy -g wolfari-deploy -m 0700 /srv/wolfari/incoming
test ! -e /srv/wolfari/bin/install-release.sh && test ! -e /srv/wolfari/bin/verify-release.py || exit 1
install -o root -g root -m 0755 deployment/install-release.sh /srv/wolfari/bin/
install -o root -g root -m 0644 deployment/verify-release.py /srv/wolfari/bin/
~~~

Cấu hình SSH bằng khóa, tắt forwarding và kiểm tra `sudo -l -U wolfari-deploy`. Dùng `visudo` với `env_reset`, không cho giữ biến tùy ý và chỉ cho phép `wolfari-deploy ALL=(root) NOPASSWD: NOSETENV: /srv/wolfari/bin/install-release.sh`. Không cho phép sudo Bash, Node, Python, Docker hoặc thay file trong bin. Installer tự giới hạn đường dẫn, số tham số, SHA, owner và phê duyệt. Dùng tài khoản quản trị độc lập để xác minh và cấp quyền.

Đặt `BE`, `WEB`, `DIGEST` bằng thông tin đã xác minh. Dùng Bash. Tải tệp vào đúng đường dẫn dưới đây bằng tài khoản tải lên. Chỉ sau khi so khớp với Actions mới tạo tệp phê duyệt. Chạy `--prepare` trước lần cài đầu tiên.

~~~bash
set -euo pipefail
[[ "$BE" =~ ^[0-9a-f]{40}$ && "$WEB" =~ ^[0-9a-f]{40}$ && "$DIGEST" =~ ^[0-9a-f]{64}$ ]] || exit 1
ARCHIVE="/srv/wolfari/incoming/$DIGEST.tar.gz"
test -f "$ARCHIVE" && test ! -L "$ARCHIVE" || exit 1
echo "$DIGEST  $ARCHIVE" | sha256sum --check -
install -o root -g root -m 0600 /dev/null "/etc/wolfari-release/approved/$DIGEST"
/srv/wolfari/bin/install-release.sh "$ARCHIVE" "$DIGEST" "$BE" "$WEB" --prepare
RELEASE="/srv/wolfari/releases/${BE:0:12}-${WEB:0:12}"
cd "$RELEASE/Wolfari-backend"
~~~

Trình cài kiểm tra manifest, cặp SHA, từng tệp, kiến trúc và dependency. Bước này chưa đổi `current`. Nếu chạy lại tạo digest khác cho cùng cặp SHA, dừng để đối chiếu. Không sửa `.prepared` hoặc ghi đè thư mục cũ.

## 3. VPS · Cấu hình ngoài mã nguồn

Chỉ tạo mới khi `/etc/wolfari` chưa tồn tại. Lưu khóa sinh ra trong kho bí mật có bản sao ngoại vi. Không chạy lại init để sửa cấu hình.

~~~bash
export WOLFARI_CONFIG_DIR=/etc/wolfari
node scripts/trial.mjs init --production --origin https://wolfari.thepiece.io.vn
chown root:wolfari /etc/wolfari /etc/wolfari/apps /etc/wolfari/apps/*
chmod 0750 /etc/wolfari /etc/wolfari/apps /etc/wolfari/apps/*
chown root:wolfari /etc/wolfari/trial-instance.json /etc/wolfari/apps/*/.env
chmod 0640 /etc/wolfari/trial-instance.json /etc/wolfari/apps/*/.env
chown root:root /etc/wolfari/.env
chmod 0600 /etc/wolfari/.env
~~~

Sửa file riêng tại `/etc/wolfari/apps/<app>/.env` bằng trình soạn thảo bảo mật. Giữ nguyên khóa theo cặp, cổng loopback và marker `single-host-production` của dự án `wolfari-production`. Bảy tiến trình dùng chung tài khoản hệ điều hành, mỗi tiến trình chỉ được truyền cấu hình của mình. Không công khai nội dung cấu hình hoặc lệnh Compose đã nội suy.

| Ứng dụng                              | Cần chốt                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| identity-service                      | Ban đầu `IDENTITY_REGISTRATION_MODE=closed`. Chỉ đổi sang `public` khi đã nghiệm thu thư, giới hạn truy cập và xác minh. Giữ `IDENTITY_REGISTRATION_ALLOWLIST=` trống. Có thể thử có kiểm soát ở chế độ `allowlist`.                                                                                                                                                                                                                           |
| automation-service                    | Điền tên miền máy chủ vào `SMTP_HOST`, cấu hình `SMTP_USER`, `SMTP_PASSWORD` và địa chỉ đã xác thực `SMTP_FROM=Wolfari <no-reply@wolfari.thepiece.io.vn>`. Dùng STARTTLS (`SMTP_PORT=587`, `SMTP_SECURE=false`, `SMTP_REQUIRE_TLS=true`) hoặc TLS ngay khi kết nối (`SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_REQUIRE_TLS=false`). Không bật Push. Khi được phép chạy SearchApi, đặt `PRICE_WATCH_PROVIDER=SEARCHAPI_GOOGLE_FLIGHTS`, `SEARCHAPI_API_KEY`, hạn mức và `PRICE_WATCH_WORKER_ENABLED=true`. Kiểm tra lịch nhắc và thông báo trong ứng dụng trước khi bật worker tương ứng. |
| finance-service và automation-service | Bật đồng thời `FINANCE_OUTBOX_ENABLED=true` và `AUTOMATION_FINANCE_NOTIFICATION_ENABLED=true` để chuyển thông báo quỹ. Để MoMo ở disabled. Giữ VietQR và xác nhận thủ công. Chỉ bật `PAYOS_MODE=live` sau khi chốt một kênh và nhập `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY`, `PAYOS_BANK_CODE`, `PAYOS_ACCOUNT_NUMBER` khớp đích nhận. Không có liên kết payOS riêng tự động cho từng Holder.                                 |
| api-gateway                           | Giữ cổng 3000, WEB_ORIGIN chính xác và hệ số giới hạn bằng 1. Với SePay cấu hình đúng một trong `BANK_WEBHOOK_SEPAY_SECRET` hoặc `BANK_WEBHOOK_SEPAY_API_KEY`. Bật cặp outbox nêu trên. Chỉ đăng ký webhook sau khi duyệt và thử đối soát riêng.                                                                                                                                                                                               |
| travel-intelligence-service           | Dùng Open-Meteo HTTPS theo gói phù hợp, `TRAVEL_WEATHER_MOCK=false`, `OSRM_PUBLIC_DEMO=false`, `OSRM_URL=http://127.0.0.1:5001`. Để DSS tắt đến khi có dữ liệu tổng hợp.                                                                                                                                                                                                                                                                       |
| trip-workspace-service, export-worker | Kiểm tra URL lời mời cùng origin, `TRIP_OUTBOX_ENABLED=true`, quyền kho ảnh và cấu hình worker đã sinh.                                                                                                                                                                                                                                                                                                                                        |

Sau mỗi lần sửa chạy `node scripts/trial.mjs check`. Nếu dịch vụ đang chạy, khởi động lại đúng unit bị đổi trong cửa sổ bảo trì và kiểm tra health. Cấu hình hợp lệ chưa chứng minh provider giao dịch thành công.

### SMTP khi nâng cấp

Cấu hình production tạo mới mặc định dùng Resend với `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=465`, `SMTP_USER=resend`, `SMTP_SECURE=true`, `SMTP_REQUIRE_TLS=false`. Cổng 465 dùng TLS ngay khi kết nối. Cấp khóa chỉ có quyền gửi cho `SMTP_PASSWORD` và xác minh tên miền của `SMTP_FROM`. Cấu hình cũ trong `/etc/wolfari/apps/automation-service/.env` phải được cập nhật riêng. Không chạy lại init để ghi đè tệp có sẵn. Không dùng Mailpit trong production.

### Google Sign-In tùy chọn

Google OAuth dùng client loại **Web application**. Nếu đã cấu hình trên Google Cloud Console, giữ client đó và đối chiếu Authorized redirect URIs với route callback hiện có của Web-new, ví dụ `https://wolfari.thepiece.io.vn/auth/google/callback`. URI phải khớp chính xác, kể cả dấu `/` cuối; khai báo trên Console không tự tạo callback trong Web.

Trước khi build gói chung, đặt **biến Actions cấp repository** `VITE_GOOGLE_OAUTH_CLIENT_ID` trong Wolfari-backend bằng Client ID công khai của Web application. Để build CI độc lập của Wolfari-web-new có cùng tính năng, đặt biến cùng tên ở repo Web-new. Build khi thiếu biến sẽ ẩn nút Google. Thay đổi ID yêu cầu build lại Web. Không tạo biến Vite chứa secret.

Trong `/etc/wolfari/apps/identity-service/.env`, đặt đủ `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URIS` và **`WEB_ORIGIN=https://wolfari.thepiece.io.vn`**. `WEB_ORIGIN` phải có ở Identity, đồng thời Gateway giữ origin tương ứng. Allowlist redirect phân cách bằng dấu phẩy; production chỉ nhận URI HTTPS cùng origin với Web. Client secret chỉ nằm ở Identity, không truyền vào build Web hoặc GitHub artifact. Không in nội dung cấu hình trong log.

Không có cấu hình Google thì API003/API169 và nhánh Google của API170 trả 404; xác thực lại bằng mật khẩu vẫn hoạt động. Nếu đặt bất kỳ biến `GOOGLE_OAUTH_*` nào phải đủ ba biến chính. Không đặt `GOOGLE_OAUTH_TOKEN_URL` hay `GOOGLE_OAUTH_CERTS_URL` trong production: hai override phục vụ test local và bị từ chối ở production. Gate đăng ký hiện tại tiếp tục áp dụng cho Google user mới; không tự mở `public` chỉ để kiểm tra OAuth.

Chạy `node scripts/trial.mjs check` sau khi nhập cấu hình. Trước khi công bố nút đăng nhập, thử callback Web-new và state/PKCE với Google thật và xác minh cookie/refresh cùng flow liên kết tài khoản. Backend không tự liên kết chỉ vì email trùng; API003 trả `409 STATE_CONFLICT` với `GOOGLE_LINK_REQUIRED`, cần đăng nhập tài khoản cũ và xác thực lại trước khi liên kết. Xem [hợp đồng và bàn giao Web-new](docs/architecture/google-oauth.md) và [hướng dẫn Google chính thức](https://developers.google.com/identity/protocols/oauth2/web-server).

## 4. VPS · Dữ liệu ban đầu trên máy trống

Chỉ chạy sau khi xác nhận máy trống và cấu hình hợp lệ. Dùng đúng Backend của bản đã chuẩn bị. Kiểm tra ba image đều trả `linux/amd64` trước khi tạo volume.

~~~bash
node scripts/trial.mjs check
node scripts/trial.mjs compose config --quiet
export WOLFARI_PLATFORM=linux/amd64
mapfile -t refs < <(awk '/image: (postgres|rabbitmq):.*@sha256:/{print $2}' infrastructure/docker-compose.yml)
test "${#refs[@]}" = 2 || exit 1
for ref in "${refs[@]}"; do
  docker pull --platform linux/amd64 "$ref"
  test "$(docker image inspect "$ref" --format '{{.Os}}/{{.Architecture}}')" = linux/amd64 || exit 1
done
node scripts/trial.mjs compose build minio
test "$(docker image inspect wolfari-minio:local --format '{{.Os}}/{{.Architecture}}')" = linux/amd64 || exit 1
node scripts/trial.mjs compose up -d --no-build --wait --wait-timeout 180 postgres rabbitmq minio
mc --version
node scripts/trial-storage.mjs PROVISION_PRODUCTION_STORAGE
~~~

Chỉ chạy provisioning với MinIO mới đã xác minh. Lệnh tạo 5 bucket riêng tư và 4 tài khoản giới hạn quyền. **Dừng trước migration.** Với lần khởi tạo DB trống, chỉ sau khi người vận hành duyệt riêng lịch sử migration và phương án phục hồi mới chạy `node scripts/trial.mjs migrate` cho identity, trip, travel, finance và automation. Lệnh trực tiếp này không kiểm tra marker migration của installer. Những lần cập nhật phải đi qua phê duyệt migration trong mục 5. Không nhập bản dump chồng lên schema đã migrate. Với phục hồi từ backup, dùng quy trình phục hồi riêng bên dưới.

### Windows → VPS · Chuyển dữ liệu riêng

Dùng kênh quản trị đã xác minh, độc lập với artifact GitHub và tài khoản deploy. Từ Backend trên Windows, đối chiếu các tệp ở `.local/dss/artifacts/data/inputs/` và `.local/osrm/vietnam-latest.osrm.*` với biên nhận `.local/production-1218/poi-vps.sha256` và `driving-vps.sha256` nếu dùng đúng bộ đã kiểm tra. Chuyển bản sao POI và Driving vào hai thư mục mới, riêng tư. Khi chuyển graph đổi **tên bản sao** từ `vietnam-latest.osrm.*` thành `vietnam.osrm.*`, giữ nguyên hậu tố và nội dung. Đặt hai biên nhận đã xác thực độc lập tại `/srv/wolfari/data/`. Không dùng tệp hash chưa kiểm chứng do bên tải lên cung cấp. Trên VPS kiểm tra đủ 4 tệp POI và 26 tệp Driving, thư mục và tệp thường do root quản lý, graph cho container đọc được.

~~~bash
(cd /srv/wolfari/data/poi && sha256sum --strict -c ../poi-vps.sha256)
(cd /srv/wolfari/data/osrm/driving && sha256sum --strict -c ../../driving-vps.sha256)
~~~

### VPS · Nạp và kiểm tra dữ liệu

Tải riêng gói Overture Việt Nam có `manifest.json`, `pois.parquet`, `golden-provinces.parquet` và `golden-sources.parquet` vào `/srv/wolfari/data/poi`. Kiểm tra SHA-256 của cả gói trước khi nhập. Ví dụ cho bản 2026-10-21.0, DuckDB cần extension postgres đúng nền tảng. Chạy từ Backend đã chuẩn bị.

~~~bash
TRAVEL=/etc/wolfari/apps/travel-intelligence-service/.env
node scripts/poi/load-golden.mjs --env "$TRAVEL"
node scripts/poi/snapshots.mjs list --env "$TRAVEL"
# Gán GOLDEN cho version vừa tạo với đủ 49 điểm.
node scripts/poi/overture-load.mjs --env "$TRAVEL" --release 2026-10-21.0 \
  --build /srv/wolfari/data/poi --golden-snapshot "$GOLDEN"
node scripts/poi/snapshots.mjs list --env "$TRAVEL"
# Gán NATIONAL cho version mới đang inactive, trạng thái complete.
node scripts/poi/gates.mjs "$NATIONAL" --against "$GOLDEN" --env "$TRAVEL"
~~~

Đọc báo cáo `.local/poi/reports` trước khi kích hoạt. Với dữ liệu đã kiểm tra local, kỳ vọng 1.218.632 điểm trên 34 mã tỉnh/thành, 49 điểm chuẩn và không thiếu ghi công. Sau khi xác nhận mới chạy `node scripts/poi/snapshots.mjs activate "$NATIONAL" --env "$TRAVEL"`. Không tự tạo ảnh POI. Chỉ nhập ảnh có quyền sử dụng. Nếu bật DSS, phải qua kiểm tra strict cho composite và intake tương ứng, ghi rõ thư mục ranh giới tuyệt đối cùng revision riêng của từng graph và profile. Phạm vi DSS giữ Hà Nội, Quảng Ninh, Hải Phòng, Huế, Đà Nẵng và TP.HCM.

Đối chiếu nguồn, phiên bản OSRM và SHA-256 của bộ MLD Việt Nam. Chép bản sao có cùng hậu tố từ `vietnam-latest.osrm.*` thành `/srv/wolfari/data/osrm/driving/vietnam.osrm.*` trên máy đích. Không sửa file gốc. Compose đã ghim OSRM v5.27.1 theo digest của manifest đa nền tảng. Không cần file env riêng cho image. Chỉ bật walking/cycling nếu có bộ graph tương ứng và cấu hình URL riêng cho cổng 5002/5003.

~~~bash
docker compose -f deployment/compose.osrm.yml config --quiet
docker compose -f deployment/compose.osrm.yml pull driving
osrm=$(docker compose -f deployment/compose.osrm.yml config --images | sort -u)
test "$(docker image inspect "$osrm" --format '{{.Os}}/{{.Architecture}}')" = linux/amd64 || exit 1
docker compose -f deployment/compose.osrm.yml up -d driving
# Đợi graph nạp xong. Yêu cầu code Ok, distance và duration dương.
curl -fsS 'http://127.0.0.1:5001/route/v1/driving/108.22,16.06;108.24,16.05?overview=false'
~~~

## 5. VPS và GitHub · HTTPS, dịch vụ và phê duyệt

Xác minh không xung đột DNS và wildcard trong Cloudflare. Chỉ thêm bản ghi proxied cho `wolfari.thepiece.io.vn` vào đúng IPv4, không tạo AAAA nếu chưa có IPv6. Giữ nameserver, domain gốc, www, MX, TXT và tên khác. Dùng Full (strict) đúng hostname. Dừng nếu phải ảnh hưởng cả zone. Cấu hình bảo trì hoặc hạn chế truy cập đến khi xong nghiệm thu, cho phép đường kiểm tra HTTPS từ VPS.

Cài chứng chỉ origin hợp lệ và khóa riêng cho host tại `/etc/caddy/tls/wolfari.pem` và `wolfari.key`. Cấp quyền đọc khóa cho Caddy. Tạo file root quản lý `/etc/caddy/cloudflare.caddy` với một dòng `trusted_proxies static` theo sau là các CIDR IPv4 và IPv6 Cloudflare đã xác minh. Chỉ cho IP Cloudflare vào cổng web của origin. Bỏ cache ở API và HTML, không biến đổi JS. Giảm ghi log URL chứa token. Trên máy trống cài mẫu Web-new làm Caddyfile, nếu đã có site thì ghép có kiểm duyệt, không thay file chung.

~~~bash
# Mẫu đi cùng release tại $RELEASE/Wolfari-web-new/deploy/Caddyfile.example
caddy validate --config /etc/caddy/Caddyfile
systemctl reload-or-restart caddy
install -m 0644 deployment/wolfari@.service deployment/wolfari.target deployment/wolfari-infra.service /etc/systemd/system/
systemctl daemon-reload
systemd-analyze verify /etc/systemd/system/{wolfari-infra.service,wolfari@.service,wolfari.target}
systemctl enable wolfari.target
~~~

Không khởi động target trước khi installer chuyển `current`. Sau khi ổn định cần thử reboot, kiểm tra cả bảy dịch vụ, Docker và graph. Các unit dùng PATH chung với installer. Chưa bật timer DSS khi chưa đủ dữ liệu.

### GitHub · Phát hành và cập nhật

Trong Backend, tạo GitHub Environment `production` giới hạn main, bắt buộc reviewer và chặn tự duyệt nếu có reviewer độc lập. Đặt biến `DEPLOY_HOST` là đích SSH thật, `DEPLOY_USER` là tài khoản tải lên. Đặt secrets `DEPLOY_SSH_KEY` và `DEPLOY_KNOWN_HOSTS` sau khi xác minh fingerprint qua kênh độc lập. Không dùng địa chỉ Cloudflare proxied làm SSH.

Với mỗi bản cập nhật, kiểm tra diff của hai script tin cậy, unit, Compose, Caddy và migration so với bản đang chạy. Nếu có thay đổi, quản trị viên xét duyệt và cập nhật riêng từ nguồn tin cậy trước khi duyệt job. Chạy lại `systemctl daemon-reload` khi thay unit. Không chạy lại init, provisioning hoặc nạp lại dữ liệu mặc định. Giữ bản trước, thử phục hồi và sao lưu trước thay đổi có ảnh hưởng. Kiểm tra dịch vụ phụ thuộc vì đổi symlink ứng dụng không thay container đang chạy.

1. Khi được phép phát hành, đặt biến **cấp repo** `DEPLOY_ENABLED=true`, chạy thủ công workflow Backend trên main với `deploy=true`. Kiểm tra lại cả hai CI và SHA trong summary. Nếu digest khác gói đã chuẩn bị, dừng và xác minh lại trước khi duyệt.
2. Trong lúc job đợi reviewer, tạo phê duyệt root đúng digest nếu chưa có. Với thay đổi migration cần bản sao đã kiểm tra phục hồi và phê duyệt bổ sung tại `/etc/wolfari-release/migrations/$DIGEST`, file rỗng root 0600. Sau đó reviewer mới duyệt trên GitHub.
3. Workflow tải đúng gói, kiểm tra lại hai đầu main rồi cài đồng bộ. Chạy `node scripts/production-readiness.mjs` từ Backend dưới `current`, kiểm tra `systemctl --failed`, nhật ký, trang /app, asset và 401 JSON từ /api/v1/auth/csrf khi chưa đăng nhập. Hoàn tất [checklist](WOLFARI_MANUAL_CHECKLIST.md) trước khi mở truy cập.
4. Đặt lại `DEPLOY_ENABLED=false` và thu hồi file phê duyệt đúng digest sau cửa sổ phát hành. Giữ bản cũ và asset đã băm để các tab cũ tiếp tục hoạt động.

## 6. VPS và máy phục hồi · Sao lưu và sự cố

Quy trình sao lưu lạnh dừng ghi và có gián đoạn. Thống nhất lịch trước khi bật. Cài `wolfari-backup.service` và `wolfari-backup.timer`, đặt `AGE_RECIPIENT` công khai trong `/etc/wolfari-backup.env`, để khóa giải mã ngoài máy và tạo `/var/backups/wolfari` quyền 0700. Thử `systemctl start wolfari-backup.service` trong bảo trì, kiểm tra dịch vụ trở lại, chuyển bản mã hóa cùng SHA-256 ra ngoài máy. Chỉ bật timer sau khi thử thành công. Timer chạy 03:00 giờ Việt Nam, không tự tải bản sao đi hoặc xóa bản cũ.

Trên máy phục hồi **trống và cô lập**, chặn gửi thư, webhook và thanh toán, xác thực hash rồi chạy `sudo bash deployment/restore.sh /absolute/backup.age /absolute/age-key.txt RESTORE_EMPTY_PRODUCTION`. Kiểm tra `/etc/wolfari-restored`, chủ sở hữu, image, 5 DB, bucket, hàng đợi, phiên bản code và dữ liệu định tuyến trước khi cho phép ghi. Giữ riêng bản phát hành, graph, cấu hình Caddy, chứng chỉ và công cụ quản trị. Xử lý thư mục giải mã theo quy trình dữ liệu nhạy cảm.

Nếu kiểm tra sau cài lỗi và schema không đổi, trình cài thử quay lại bản trước rồi báo job lỗi. Nếu là lần cài đầu hoặc schema đã thay đổi, dịch vụ ghi sẽ dừng. Giữ bảo trì, kiểm tra journal và lịch sử migration, chọn sửa tiến hoặc phục hồi trên máy riêng đã kiểm chứng. Không tự động hạ schema hay nạp bản cũ lên dữ liệu đang phục vụ.
