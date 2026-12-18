# Triển khai Wolfari trên một VPS ARM64

Chỉ áp dụng cho Web-new và Backend tại `https://wolfari.thepiece.io.vn`, API cùng nguồn ở `/api/v1`. Quy trình này dành cho người vận hành sau khi được phép triển khai. Push lên main chỉ tạo bản ứng viên. Giữ `DEPLOY_ENABLED` trống hoặc `false` trong thời gian chuẩn bị.

## 1. Kiểm kê trước khi thay đổi

Mục tiêu là OCI VM.Standard.A1.Flex, Ubuntu 24.04 LTS arm64, 2 OCPU, RAM 12 GB và đĩa 150 GB. Xác nhận VM được cấp, địa chỉ IP, bản vá, đồng hồ, ổ đĩa, RAM trống và đường SSH dự phòng. Đo lại khi chạy OSRM, nhập POI, tạo PDF và sao lưu. Chưa có kết quả đo tải trên máy này.

~~~bash
uname -m
free -h
df -h
sudo ss -lntup
sudo docker context show
sudo docker ps -a
sudo docker volume ls
sudo systemctl list-unit-files 'wolfari*'
~~~

Dừng nếu đã có dịch vụ, dữ liệu, volume, cấu hình, thư mục hoặc cổng trùng. Không dùng reset, prune hay ghi đè. Chỉ dùng Docker rootful trên máy đích. Cài Docker Engine và Compose plugin, Node 24 cùng Corepack trong PATH của systemd, Python 3.12, Caddy hỗ trợ trusted_proxies_strict, MinIO Client `mc`, age, curl, tar, flock và công cụ quản trị hệ thống. Kiểm tra chữ ký và kiến trúc của các gói, cho phép lấy dependency theo lockfile. Không cấp nhóm docker cho tài khoản ứng dụng hay tài khoản tải bản phát hành.

Tạo tài khoản dịch vụ hệ thống `wolfari` không đăng nhập và một tài khoản SSH riêng cho Actions, ví dụ `wolfari-deploy`. Chỉ cho tài khoản SSH ghi vào `incoming`, cấp sudo không tương tác duy nhất cho entrypoint đã kiểm duyệt. Khóa SSH không có quyền shell root, chuyển tiếp cổng hay sửa file đã chuẩn bị. Giới hạn SSH từ mạng quản trị và đường ra của runner được duyệt. Kiểm tra chính sách mạng của OCI và máy chủ trước khi mở cổng.

## 2. Chuẩn bị cặp bản phát hành

Trong Backend, kiểm tra **Contracts and foundation** và **CI** của Web-new trên đúng hai SHA main. Tải artifact `paired-arm64` của **Paired ARM64 release**, giải nén lớp ZIP để lấy `release.tar.gz`. Lưu hai SHA đầy đủ và SHA-256 từ phần tóm tắt của cùng lượt chạy. Xác minh độc lập rồi lưu trữ riêng vì artifact trên Actions chỉ giữ 7 ngày. Không gửi khóa, dữ liệu POI riêng, graph, bản sao DB hoặc .env qua artifact.

Trên máy mới, dùng quyền root cho các bước quản trị. Từ checkout Backend đã duyệt và đối chiếu SHA, cài hai chương trình tin cậy trước khi cho phép tài khoản SSH tải tệp. Không chạy chương trình do tài khoản tải lên tự cung cấp.

~~~bash
install -d -o root -g root -m 0755 /srv/wolfari /srv/wolfari/{bin,releases,shared,data}
install -d -o wolfari-deploy -g wolfari-deploy -m 0700 /srv/wolfari/incoming
install -d -o root -g root -m 0700 /etc/wolfari-release /etc/wolfari-release/{approved,migrations}
install -o root -g root -m 0755 deployment/install-release.sh /srv/wolfari/bin/
install -o root -g root -m 0644 deployment/verify-release.py /srv/wolfari/bin/
~~~

Đặt `BE`, `WEB`, `DIGEST` bằng thông tin đã xác minh. Dùng Bash. Tải tệp vào đúng đường dẫn dưới đây bằng tài khoản tải lên. Chỉ sau khi so khớp với Actions mới tạo tệp phê duyệt. Chạy `--prepare` trước lần cài đầu tiên.

~~~bash
set -euo pipefail
ARCHIVE="/srv/wolfari/incoming/$DIGEST.tar.gz"
echo "$DIGEST  $ARCHIVE" | sha256sum --check -
install -o root -g root -m 0600 /dev/null "/etc/wolfari-release/approved/$DIGEST"
/srv/wolfari/bin/install-release.sh "$ARCHIVE" "$DIGEST" "$BE" "$WEB" --prepare
RELEASE="/srv/wolfari/releases/${BE:0:12}-${WEB:0:12}"
cd "$RELEASE/Wolfari-backend"
~~~

Trình cài kiểm tra manifest, cặp SHA, từng tệp, kiến trúc và dependency. Bước này chưa đổi `current`. Nếu chạy lại tạo digest khác cho cùng cặp SHA, dừng để đối chiếu. Không sửa `.prepared` hoặc ghi đè thư mục cũ.

## 3. Cấu hình ngoài mã nguồn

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

| Ứng dụng | Cần chốt |
| --- | --- |
| identity-service | Ban đầu `IDENTITY_REGISTRATION_MODE=closed`. Chỉ đổi sang `public` khi đã nghiệm thu thư, giới hạn truy cập và xác minh. Giữ `IDENTITY_REGISTRATION_ALLOWLIST=` trống. Có thể thử có kiểm soát ở chế độ `allowlist`. |
| automation-service | Điền `SMTP_USER`, `SMTP_PASSWORD` của Brevo, `SMTP_HOST=smtp-relay.brevo.com`, cổng 587, `SMTP_REQUIRE_TLS=true`, người gửi đã xác thực dạng `Wolfari <no-reply@wolfari.thepiece.io.vn>`. Không bật Push. Khi được phép chạy SearchApi, đặt `PRICE_WATCH_PROVIDER=SEARCHAPI_GOOGLE_FLIGHTS`, `SEARCHAPI_API_KEY`, hạn mức và `PRICE_WATCH_WORKER_ENABLED=true`. Kiểm tra lịch nhắc và thông báo trong ứng dụng trước khi bật worker tương ứng. |
| finance-service và automation-service | Bật đồng thời `FINANCE_OUTBOX_ENABLED=true` và `AUTOMATION_FINANCE_NOTIFICATION_ENABLED=true` để chuyển thông báo quỹ. Để MoMo ở disabled. Giữ VietQR và xác nhận thủ công. Chỉ bật `PAYOS_MODE=live` sau khi chốt một kênh và nhập `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY`, `PAYOS_BANK_CODE`, `PAYOS_ACCOUNT_NUMBER` khớp đích nhận. Không có liên kết payOS riêng tự động cho từng Holder. |
| api-gateway | Giữ cổng 3000, WEB_ORIGIN chính xác và hệ số giới hạn bằng 1. Với SePay cấu hình đúng một trong `BANK_WEBHOOK_SEPAY_SECRET` hoặc `BANK_WEBHOOK_SEPAY_API_KEY`. Bật cặp outbox nêu trên. Chỉ đăng ký webhook sau khi duyệt và thử đối soát riêng. |
| travel-intelligence-service | Dùng Open-Meteo HTTPS theo gói phù hợp, `TRAVEL_WEATHER_MOCK=false`, `OSRM_PUBLIC_DEMO=false`, `OSRM_URL=http://127.0.0.1:5001`. Để DSS tắt đến khi có dữ liệu tổng hợp. |
| trip-workspace-service, export-worker | Kiểm tra URL lời mời cùng origin, `TRIP_OUTBOX_ENABLED=true`, quyền kho ảnh và cấu hình worker đã sinh. |

Sau mỗi lần sửa chạy `node scripts/trial.mjs check`. Nếu dịch vụ đang chạy, khởi động lại đúng unit bị đổi trong cửa sổ bảo trì và kiểm tra health. Cấu hình hợp lệ chưa chứng minh provider giao dịch thành công.

## 4. Dữ liệu ban đầu trên máy trống

~~~bash
node scripts/trial.mjs check
node scripts/trial.mjs compose config --quiet
node scripts/trial.mjs compose build minio
node scripts/trial.mjs compose up -d --wait --wait-timeout 180 postgres rabbitmq minio
node scripts/trial-storage.mjs PROVISION_PRODUCTION_STORAGE
node scripts/trial.mjs migrate
~~~

Chỉ chạy provisioning với MinIO mới đã xác minh. Lệnh tạo 5 bucket riêng tư và 4 tài khoản giới hạn quyền. Lệnh migrate áp dụng lịch sử cho identity, trip, travel, finance và automation. Không nhập bản dump chồng lên schema đã migrate. Với phục hồi từ backup, dùng quy trình phục hồi riêng bên dưới.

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

Đối chiếu nguồn, phiên bản OSRM và SHA-256 của bộ MLD Việt Nam. Chép bản sao có cùng hậu tố từ `vietnam-latest.osrm.*` thành `/srv/wolfari/data/osrm/driving/vietnam.osrm.*` trên máy đích. Không sửa file gốc. Đặt `WOLFARI_OSRM_IMAGE` trong `/etc/wolfari-osrm.env` bằng tham chiếu image ARM64 đúng phiên bản kèm `@sha256`. Kiểm tra kiến trúc sau khi pull. Chỉ bật walking/cycling nếu có bộ graph tương ứng và cấu hình URL riêng cho cổng 5002/5003.

~~~bash
docker compose --env-file /etc/wolfari-osrm.env -f deployment/compose.osrm.yml up -d driving
curl -fsS 'http://127.0.0.1:5001/route/v1/driving/108.22,16.06;108.24,16.05?overview=false'
~~~

## 5. HTTPS, dịch vụ và phê duyệt

Xác minh không xung đột DNS và wildcard trong Cloudflare. Chỉ thêm bản ghi proxied cho `wolfari.thepiece.io.vn` vào đúng IPv4, không tạo AAAA nếu chưa có IPv6. Giữ nameserver, domain gốc, www, MX, TXT và tên khác. Dùng Full (strict) đúng hostname. Dừng nếu phải ảnh hưởng cả zone. Cấu hình bảo trì hoặc hạn chế truy cập đến khi xong nghiệm thu, cho phép đường kiểm tra HTTPS từ VPS.

Cài chứng chỉ origin hợp lệ và khóa riêng cho host tại `/etc/caddy/tls/wolfari.pem` và `wolfari.key`. Cấp quyền đọc khóa cho Caddy. Tạo file root quản lý `/etc/caddy/cloudflare.caddy` với một dòng `trusted_proxies static` theo sau là các CIDR IPv4 và IPv6 Cloudflare đã xác minh. Chỉ cho IP Cloudflare vào cổng web của origin. Bỏ cache ở API và HTML, không biến đổi JS. Giảm ghi log URL chứa token. Trên máy trống cài mẫu Web-new làm Caddyfile, nếu đã có site thì ghép có kiểm duyệt, không thay file chung.

~~~bash
caddy validate --config /etc/caddy/Caddyfile
systemctl reload-or-restart caddy
install -m 0644 deployment/wolfari@.service deployment/wolfari.target deployment/wolfari-infra.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable wolfari.target
~~~

Trong Backend, tạo GitHub Environment `production` giới hạn main, bắt buộc reviewer và chặn tự duyệt nếu có reviewer độc lập. Đặt biến `DEPLOY_HOST` là đích SSH thật, `DEPLOY_USER` là tài khoản tải lên. Đặt secrets `DEPLOY_SSH_KEY` và `DEPLOY_KNOWN_HOSTS` sau khi xác minh fingerprint qua kênh độc lập. Không dùng địa chỉ Cloudflare proxied làm SSH.

1. Khi được phép phát hành, đặt biến **cấp repo** `DEPLOY_ENABLED=true`, chạy thủ công workflow Backend trên main với `deploy=true`. Kiểm tra lại cả hai CI và SHA trong summary. Nếu digest khác gói đã chuẩn bị, dừng và xác minh lại trước khi duyệt.
2. Trong lúc job đợi reviewer, tạo phê duyệt root đúng digest nếu chưa có. Với thay đổi migration cần bản sao đã kiểm tra phục hồi và phê duyệt bổ sung tại `/etc/wolfari-release/migrations/$DIGEST`, file rỗng root 0600. Sau đó reviewer mới duyệt trên GitHub.
3. Workflow tải đúng gói, kiểm tra lại hai đầu main rồi cài đồng bộ. Chạy `node scripts/production-readiness.mjs` từ Backend dưới `current`, kiểm tra `systemctl --failed`, nhật ký, trang /app, asset và 401 JSON từ /api/v1/auth/csrf khi chưa đăng nhập. Hoàn tất [checklist](WOLFARI_MANUAL_CHECKLIST.md) trước khi mở truy cập.
4. Đặt lại `DEPLOY_ENABLED=false` và thu hồi file phê duyệt đúng digest sau cửa sổ phát hành. Giữ bản cũ và asset đã băm để các tab cũ tiếp tục hoạt động.

## 6. Sao lưu và sự cố

Quy trình sao lưu lạnh dừng ghi và có gián đoạn. Thống nhất lịch trước khi bật. Cài `wolfari-backup.service` và `wolfari-backup.timer`, đặt `AGE_RECIPIENT` công khai trong `/etc/wolfari-backup.env`, để khóa giải mã ngoài máy và tạo `/var/backups/wolfari` quyền 0700. Thử `systemctl start wolfari-backup.service` trong bảo trì, kiểm tra dịch vụ trở lại, chuyển bản mã hóa cùng SHA-256 ra ngoài máy. Chỉ bật timer sau khi thử thành công. Timer chạy 03:00 giờ Việt Nam, không tự tải bản sao đi hoặc xóa bản cũ.

Trên máy phục hồi **trống và cô lập**, chặn gửi thư, webhook và thanh toán, xác thực hash rồi chạy `sudo bash deployment/restore.sh /absolute/backup.age /absolute/age-key.txt RESTORE_EMPTY_PRODUCTION`. Kiểm tra `/etc/wolfari-restored`, chủ sở hữu, image, 5 DB, bucket, hàng đợi, phiên bản code và dữ liệu định tuyến trước khi cho phép ghi. Giữ riêng bản phát hành, graph, cấu hình Caddy, chứng chỉ và công cụ quản trị. Xử lý thư mục giải mã theo quy trình dữ liệu nhạy cảm.

Nếu kiểm tra sau cài lỗi và schema không đổi, trình cài thử quay lại bản trước rồi báo job lỗi. Nếu là lần cài đầu hoặc schema đã thay đổi, dịch vụ ghi sẽ dừng. Giữ bảo trì, kiểm tra journal và lịch sử migration, chọn sửa tiến hoặc phục hồi trên máy riêng đã kiểm chứng. Không tự động hạ schema hay nạp bản cũ lên dữ liệu đang phục vụ.
