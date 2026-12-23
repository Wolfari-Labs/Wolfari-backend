# Chạy toàn bộ hệ thống bằng Docker Compose

`compose.stack.yml` khởi chạy toàn bộ backend Wolfari trên một máy bằng một lệnh. Stack gồm:

- 4 container hạ tầng: PostgreSQL, RabbitMQ, MinIO, Mailpit.
- 1 job migration.
- 7 ứng dụng, mỗi ứng dụng một container và một image riêng: API Gateway, Identity, Trip Workspace, Travel Intelligence, Finance, Automation, Export Worker.

Stack dùng cho chấm điểm, demo và kiểm thử thủ công. Đây không phải cấu hình production. Triển khai thử trên máy chủ vẫn theo [deployment/README.md](../../deployment/README.md).

## Chạy cùng Web-new và Web-admin

Đặt ba repo `Wolfari-backend`, `Wolfari-web-new` và `web-admin` trong cùng thư mục. Chạy `corepack pnpm install --frozen-lockfile` rồi `corepack pnpm build` trong từng repo web. Dừng Vite nếu đang dùng cổng 5173 hoặc 5174. Từ thư mục Backend, chạy các lệnh sau.

```sh
node scripts/stack.mjs full
node scripts/stack.mjs check
```

- Mở [Web-new](http://127.0.0.1:5173) bằng `127.0.0.1` và [Web-admin](http://localhost:5174) bằng `localhost`. Hai hostname tách cookie dù chạy trên cùng máy.
- Caddy chỉ đọc hai thư mục `dist`. Sau khi đổi giao diện, build lại web tương ứng. Các yêu cầu API đi qua Gateway thật. Web-new chặn đường dẫn quản trị. Web-admin chỉ chuyển tiếp đăng nhập, phiên, hồ sơ và API quản trị.
- Đăng ký trên Web-new, xác minh qua [Mailpit](http://127.0.0.1:38025), rồi cấp quyền bằng [CLI quản trị](admin-console.md). Bản cài mới không có tài khoản mặc định.
- Nếu có graph MLD tại `.local/osrm/vietnam-latest.osrm.partition`, lệnh `full` bật OSRM ô tô trên cổng 5001. Dừng OSRM độc lập trước khi chạy. Khi thiếu graph, các chức năng không cần chỉ đường vẫn chạy.
- `node scripts/stack.mjs up` chỉ khởi động backend và có thể gỡ các container bổ sung. Dùng `full` khi cần cả hai web. Khi các image backend đã được build từ đúng mã nguồn, `node scripts/stack.mjs full --no-build` khởi động lại bằng image có sẵn. Lệnh `down` giữ các volume.
- [Baseline PostgreSQL](../database/README.md) dành cho DB trống. Lịch sử cũ hoặc checksum khác sẽ làm job migration dừng.

## Yêu cầu

- Docker Desktop hoặc Docker Engine có Compose v2.
- Node.js 24. Chỉ cần để sinh cấu hình; `scripts/stack.mjs` chỉ dùng thư viện có sẵn của Node, nên **không cần** chạy `pnpm install` trên máy host.

## Lệnh

```sh
node scripts/stack.mjs up      # sinh cấu hình (lần đầu), build image, khởi chạy, chờ tất cả healthy
node scripts/stack.mjs check   # Gateway /health/ready và trạng thái container
node scripts/stack.mjs down    # dừng container, giữ dữ liệu (volume)
node scripts/stack.mjs compose logs -f finance-service   # lệnh docker compose bất kỳ cho stack này
```

Nếu đã cài pnpm thì dùng các lệnh tương đương `corepack pnpm stack:up`, `stack:check`, `stack:down`.

`up` và `down` chạy kèm `--remove-orphans`. Container nào không còn trong file compose (ví dụ container `net` của bản stack cũ) sẽ được gỡ, để nó không giữ các cổng trên máy host.

Lần build đầu tải dependency và build toàn bộ monorepo nên mất vài phút. Các lần sau dùng cache.

Sau khi đã chạy `node scripts/stack.mjs init`, có thể dùng Compose trực tiếp:

```sh
docker compose -f compose.stack.yml up -d --build --remove-orphans --wait
```

Lệnh này không nạp `compose.stack.postgres-port.yml`, nên không publish PostgreSQL dù có đặt `STACK_POSTGRES_PORT`; nếu PostgreSQL đang được publish thì lệnh này tạo lại container `postgres` không có cổng. Khi cần cổng, thêm `-f compose.stack.postgres-port.yml` ngay sau `-f compose.stack.yml`.

## Thứ tự khởi động

1. `postgres`, `rabbitmq`, `minio`, `mailpit` khởi động và chờ đến khi healthy.
2. `migrate` chạy migration của từng service, mỗi service dùng role riêng (`identity_app`, `trip_app`...), giống `pnpm db:migrate`. Sau đó job này thoát.
3. Năm service nghiệp vụ và Export Worker khởi động khi migration xong và hạ tầng healthy. Healthcheck gọi `/health/ready` của từng app (Export Worker gọi `/health/live`).
4. `api-gateway` khởi động sau khi cả 5 service nghiệp vụ healthy.

## Cổng trên máy host

Mọi cổng publish đều chỉ bind `127.0.0.1`. Mỗi cổng do chính container đó publish. Trong các ứng dụng, chỉ Gateway có cổng ra host.

| Thành phần | Mặc định | Biến để đổi |
|---|---|---|
| API Gateway (REST `/api/v1`) | `127.0.0.1:3000` | `STACK_GATEWAY_PORT` |
| Mailpit UI (email đã gửi) | `127.0.0.1:38025` | `STACK_MAILPIT_UI_PORT` |
| RabbitMQ Management UI | `127.0.0.1:35672` | `STACK_RABBITMQ_UI_PORT` |
| MinIO Console | `127.0.0.1:39001` | `STACK_MINIO_CONSOLE_PORT` |
| PostgreSQL | không publish | đặt `STACK_POSTGRES_PORT` để publish |

PostgreSQL không có cổng ra host, vì cổng đã publish thì container nào cũng tới được (xem mục Mô hình mạng). Khi cần xem dữ liệu:

- Dùng psql ngay trong container: `node scripts/stack.mjs compose exec postgres psql -U wolfari_admin -d postgres`. Tên user lấy từ `POSTGRES_USER` trong `.local/stack/postgres.env`.
- Hoặc publish tạm cho một client như DBeaver: `STACK_POSTGRES_PORT=35432 node scripts/stack.mjs up`. Trên PowerShell: `$env:STACK_POSTGRES_PORT='35432'; node scripts/stack.mjs up`. Biến này làm `stack.mjs` nạp thêm [`compose.stack.postgres-port.yml`](../../compose.stack.postgres-port.yml). Trong lúc cần cổng, giữ biến này cho mọi lệnh `stack.mjs up` và `stack.mjs compose up` hoặc `compose run`. Nếu chạy các lệnh đó khi thiếu biến, Compose tạo lại container `postgres` không có cổng, và PostgreSQL khởi động lại. Muốn bỏ cổng: xóa biến rồi chạy lại `node scripts/stack.mjs up`.

Cổng Gateway trùng với `pnpm dev`, nên không chạy hai môi trường cùng lúc. Nếu cần chạy song song, đặt `STACK_GATEWAY_PORT` sang cổng khác. Môi trường demo (`demo:*`) dùng cổng `13000` và các cổng `1xxxx` nên không trùng.

## Mô hình mạng

Mỗi container có địa chỉ mạng riêng trên mạng nội bộ của Docker. Các service tìm nhau bằng tên service qua DNS của Docker, ví dụ Gateway gọi Trip ở `trip-workspace-service:3202`. Giữa các container không có địa chỉ IP nào được ghi cứng.

Stack dùng hai mạng:

| Mạng | Thành viên | Dùng cho |
|---|---|---|
| `services` | API Gateway, 5 service nghiệp vụ, Export Worker | REST và gRPC từ Gateway tới các service; mọi kết nối từ Export Worker |
| `data` | 5 service nghiệp vụ, PostgreSQL, RabbitMQ, MinIO, Mailpit, job `migrate` | database, message broker, object storage, SMTP; gRPC giữa các service nghiệp vụ (đo ở V1) |

Gateway không nằm trong mạng `data`. Gateway không phân giải được tên `postgres`, `rabbitmq`, `minio`, `mailpit` và không mở được kết nối tới các cổng nội bộ của chúng.

gRPC giữa hai service nghiệp vụ đi qua mạng `data`, không qua `services`. Kết quả này đã đo ở V1 (mục Kiểm chứng khi chạy của ADR-11). Lý do: hai mạng đều là bridge thường và không đặt `gw_priority`. Khi container gọi và container được gọi cùng ở hai mạng, Docker DNS chỉ trả địa chỉ của endpoint được xếp trước. Theo mã nguồn moby (`daemon/libnetwork/sandbox.go`), khi các khóa khác bằng nhau, endpoint được xếp theo tên mạng, nên `wolfari-stack_data` đứng trước `wolfari-stack_services`. Tài liệu Docker không mô tả thứ tự này. Gateway và Export Worker chỉ ở `services`, nên mọi kết nối của chúng tới service nghiệp vụ đi qua `services`.

Hệ quả: gRPC giữa các service đi chung mạng với MinIO và Mailpit. Hai container này chạy root và có `NET_RAW` (đo ở V2). Hướng xử lý là việc tiếp theo, chưa làm:

- Thêm `cap_drop: [NET_RAW]` cho các container chạy root (giai đoạn 2). Cách này giảm rủi ro một container trên `data` nghe lén traffic của container khác.
- `gw_priority` trên mạng `services` có thể đổi thứ tự trên. Docker chỉ mô tả `gw_priority` cho việc chọn default gateway, không mô tả tác dụng lên DNS. Nếu dùng thì phải đo lại V1.
- Không dựa vào thứ tự tên mạng, ví dụ đổi tên để `services` đứng trước. Thứ tự này không được Docker cam kết.

Credential database được tách theo service: mỗi service nghiệp vụ chỉ có user và mật khẩu database của chính nó. RabbitMQ và MinIO thì chưa tách. Identity, Trip, Automation và Finance dùng chung user mặc định của RabbitMQ. Identity, Trip, Finance và Travel dùng user root của MinIO làm access key (`scripts/config.mjs`). Bucket chỉ thuộc một service theo tên. Việc tách user theo service đã được lên kế hoạch, chưa làm (xem mục Giới hạn).

Chỉ Gateway và giao diện quản trị của hạ tầng được publish ra máy host. Các service nghiệp vụ không có cổng nào ra ngoài.

Phân đoạn mạng chỉ bảo vệ các cổng không publish. Docker cho mọi container tới được một cổng đã publish ra máy host, bằng IP của container đó hoặc qua `host.docker.internal` trên Docker Desktop. Các giao diện quản trị (RabbitMQ, MinIO Console, Mailpit) được publish để demo, nên không nằm sau phân đoạn này. Vì vậy PostgreSQL chỉ được publish khi đặt `STACK_POSTGRES_PORT`.

Docker chuyển request từ host vào Gateway qua NAT. Vì vậy Gateway thấy cùng một địa chỉ client (gateway của mạng Docker) cho mọi request từ máy host, và rate limit theo IP tính chung cho cả máy.

Khi stack đang chạy, có thể xem DNS của Docker trả tên service về địa chỉ nào:

```sh
node scripts/stack.mjs compose exec api-gateway getent hosts trip-workspace-service
```

### Chế độ mạng nội bộ của ứng dụng

Biến `WOLFARI_INTERNAL_NETWORK` chọn chế độ. Quy tắc nằm ở [`packages/common/src/internal-network.ts`](../../packages/common/src/internal-network.ts) và mọi app dùng chung.

| Chế độ | App bind | Địa chỉ nội bộ được chấp nhận | Dùng ở |
|---|---|---|---|
| `loopback` (mặc định) | `127.0.0.1` | chỉ `127.0.0.1:<port>` | `pnpm dev`, CI, demo, single-host trial, production |
| `container` | `0.0.0.0` | thêm tên Docker của 5 service nghiệp vụ, ví dụ `identity-service:3201` | stack này |

Ở cả hai chế độ, cổng phải nằm trong khoảng 1024–65535.

Ở chế độ `container`, chỉ chấp nhận đúng 5 tên: `identity-service`, `trip-workspace-service`, `travel-intelligence-service`, `finance-service`, `automation-service`. Nhờ danh sách cố định này, secret của bên gọi chỉ được gửi tới một service nghiệp vụ. Một tên khác có thể là container khác của stack (ví dụ `postgres` hay `api-gateway`, Docker trả về địa chỉ thật của chúng). Nếu Docker không biết tên đó thì truy vấn được chuyển lên DNS của máy host.

Một tên đúng cũng tạm vắng trong Docker DNS khi container của nó đang dừng hoặc khởi động lại. Vì vậy các app và job `migrate` chạy với hai thiết lập DNS:

- `dns_search: "."`: không có search domain, nên tên vắng mặt không bị ghép thêm domain tìm kiếm của máy host (ví dụ `identity-service.<domain công ty>`).
- `dns_opt: ["ndots:1"]`: khi `ndots` được đặt rõ, Docker tự trả lời truy vấn địa chỉ (A/AAAA) của một tên một nhãn mà nó không biết, thay vì chuyển ra ngoài.

Hai thiết lập này cần đi cùng nhau: nếu chỉ có `ndots:1` mà máy host có search domain, tên một nhãn sẽ được tra kèm domain đó trước. Đo trên Docker Desktop với một tên một nhãn không tồn tại: `dns.lookup` của Node (dùng cho HTTP và gRPC) trả `ENOTFOUND` sau 4 ms, so với 2,5 giây khi truy vấn bị chuyển ra ngoài; `dns.resolve4` trả `ENODATA` ngay thay vì `ETIMEOUT`. Tên service và tên miền đầy đủ như `example.com` vẫn phân giải bình thường.

Thiết lập DNS chỉ có tác dụng với truy vấn địa chỉ. Truy vấn TXT luôn được Docker chuyển ra ngoài, kể cả khi service đang chạy. Theo mặc định, `@grpc/grpc-js` tra bản ghi TXT của tên service để lấy service config (retry, hedging, timeout). Vì vậy mọi gRPC client nội bộ được tạo với `GRPC_CLIENT_OPTIONS` của `@wolfari/contracts` (`grpc.service_config_disable_resolution: 1`), và không client nào lấy cấu hình từ DNS.

Production từ chối chế độ `container`: app dừng ngay khi khởi động. Lý do là gRPC và HTTP nội bộ chưa có TLS. Mỗi cặp gọi được xác thực bằng một shared secret riêng (ví dụ `GATEWAY_TRIP_SECRET`) nhưng không được mã hóa. Code chỉ chặn chế độ này khi `NODE_ENV=production`. Stack luôn chạy `NODE_ENV=development`.

Bản trước của tài liệu này (PR #46) đặt TLS cho gRPC nội bộ làm điều kiện để tách địa chỉ từng container. Chế độ `container` tách địa chỉ khi chưa có TLS. Đánh đổi này, mô hình mối đe dọa và cách kiểm chứng được ghi ở mục ADR-11. Muốn dùng mô hình này cho triển khai thật thì vẫn phải có mTLS cho traffic nội bộ trước. Việc đó là một quyết định riêng (ADR-12) và chưa làm.

## Cấu hình và secrets

`node scripts/stack.mjs init` (cũng được gọi bởi `up`) sinh cấu hình vào `.local/stack/`. Thư mục này nằm trong `.gitignore`. Cấu hình được sinh bằng cùng hàm `initEnvironment` với `pnpm env:init`. Secret chỉ sinh một lần và được giữ khi chạy lại.

| File | Container dùng |
|---|---|
| `apps/<app>/.env` | container của app đó. Địa chỉ nội bộ vẫn là `127.0.0.1`, như `pnpm env:init` sinh ra, để lần chạy lại kiểm tra được |
| `apps/<app>/container.env` | container của app đó, nạp sau `.env`: `WOLFARI_INTERNAL_NETWORK=container` và mọi địa chỉ nội bộ trỏ `127.0.0.1` được đổi sang tên service (`postgres`, `rabbitmq`, `minio`, `mailpit`, `identity-service`...) |
| `postgres.env`, `rabbitmq.env`, `minio.env` | đúng container hạ tầng tương ứng, chỉ chứa credential của nó |
| `migrate.env` | job `migrate` (5 `DATABASE_URL`, trỏ `postgres:5432`) |

`container.env` được sinh lại mỗi lần `init`. Các origin mà trình duyệt mở (`WEB_ORIGIN`, link trong email) không bị đổi.

Stack bật cùng các cờ với profile demo:

- Trip: outbox và vòng đời thành viên.
- Finance: outbox; MoMo sandbox tắt.
- Automation: thông báo Finance và worker theo dõi giá vé.

Mọi app chạy với `NODE_ENV=development`.

Muốn dùng provider thật (SearchApi, payOS, OSRM, Geoapify...), điền khóa vào `.local/stack/apps/<app>/.env` rồi chạy lại `node scripts/stack.mjs up`. Không commit các file này. Không điền khóa thanh toán thật (live) vào stack (xem mục Không làm của ADR-11).

## Web và Mobile

Gateway không bật CORS và gắn cookie refresh với `WEB_ORIGIN`. Mặc định `WEB_ORIGIN` là `http://127.0.0.1:5173`, khớp với dev server của Wolfari-web-new. Dev server này proxy `/api` tới `http://127.0.0.1:3000`.

Nếu Web chạy ở origin khác, đặt biến `STACK_WEB_ORIGIN`, ví dụ `STACK_WEB_ORIGIN=http://localhost:4173`, rồi chạy lại `node scripts/stack.mjs up`.

## Dữ liệu

Volume có tên `wolfari-stack_postgres_data`, `wolfari-stack_rabbitmq_data` và `wolfari-stack_minio_data`, tách biệt với môi trường development (`wolfari_*`) và demo (`wolfari-demo_*`). `down` giữ nguyên dữ liệu.

RabbitMQ chạy với hostname cố định `wolfari-stack`, vì RabbitMQ đặt tên node và thư mục dữ liệu theo hostname. Nhờ vậy tin nhắn còn trong hàng đợi, kể cả hàng đợi retry và DLQ, vẫn còn sau khi container được tạo lại.

Xóa dữ liệu của stack là thao tác không hoàn tác được. Chỉ chạy khi chắc chắn:

```sh
docker compose -f compose.stack.yml down -v --remove-orphans
```

## Giới hạn

- Traffic nội bộ không mã hóa (xem mục Mô hình mạng và mục ADR-11).
- gRPC giữa các service nghiệp vụ đi qua `data`, chung mạng với MinIO và Mailpit chạy root có `NET_RAW` (V1, V2). Việc tiếp theo đã lên kế hoạch: `cap_drop: [NET_RAW]` cho các container chạy root. Chưa làm.
- Credential RabbitMQ và MinIO dùng chung giữa các service (xem mục Mô hình mạng). Một service bị chiếm có thể đọc hoặc xóa object của service khác, publish bất kỳ event nào hoặc xóa hàng đợi của service khác. Việc tiếp theo đã lên kế hoạch: mỗi service một user RabbitMQ có quyền riêng và một user MinIO có bucket policy riêng. Chưa làm.
- Một job `migrate` chung chạy migration của cả 5 service, và mọi app chờ job này thoát thành công (`x-app` trong `compose.stack.yml`). Vì vậy migration lỗi của một service làm cả stack không khởi động được, kể cả Export Worker không có database. Việc tiếp theo đã lên kế hoạch: mỗi service một job migrate, chỉ chặn service đó. Chưa làm.
- Không có OSRM trong stack. Tính tuyến đường cần `OSRM_PUBLIC_DEMO=true` (xem README, mục OSRM). Trong container, `OSRM_URL` mặc định `http://127.0.0.1:5001` trỏ vào chính container Travel, không tới OSRM chạy trên máy host.
- Export Worker mới là khung: container chạy và healthy nhưng chưa xử lý nghiệp vụ.
- Thanh toán thật (payOS, MoMo checkout) tắt cho đến khi được cấu hình rõ.

## ADR-11: gRPC và HTTP nội bộ không mã hóa trong stack

Mục này ghi quyết định theo dạng MADR.

### Trạng thái

Đề xuất. Code của chế độ `container` đã có trên main qua PR #47. Nhóm xác nhận hoặc bác bỏ đánh đổi này trong PR chứa mục này. Khi nhóm trả lời, một commit riêng sẽ cập nhật trạng thái.

Nếu được chấp nhận, ADR-11 thay điều kiện TLS mà PR #46 đặt ra, nhưng chỉ cho stack chấm điểm. Production và bản thử không đổi.

### Bối cảnh

- PR #46 chạy mọi container trong một network namespace chung (container `net`). Tài liệu của PR #46 đặt TLS cho gRPC nội bộ làm điều kiện để tách địa chỉ từng container.
- Môn học yêu cầu Docker Compose, mỗi service một container. Hệ thống được chấm trên một máy.
- PR #47 cho mỗi container một địa chỉ riêng (chế độ `container`) khi chưa có TLS. gRPC và HTTP nội bộ vẫn là plaintext.
- Bên gọi được xác thực bằng 16 shared secret theo cặp, mỗi secret 256 bit, sinh trong `scripts/config.mjs`. Secret được gửi trong metadata `x-service-secret`. Service nhận còn kiểm tra danh mục bên gọi theo từng RPC và `x-correlation-id`.
- Chỉ Gateway gọi `ValidateSession` của Identity. Service phía sau tin `actor_user_id` mà bên gọi gửi (mô hình trusted subsystem). Quyền truy cập được kiểm tra fail-closed tại service sở hữu dữ liệu.

### Yếu tố quyết định

- DR1: Tiêu chí của môn học: mỗi service một container, và các service tìm nhau bằng service discovery quan sát được.
- DR2: Stack chạy trên một máy, chỉ có dữ liệu tổng hợp và thanh toán sandbox.
- DR3: Máy host chỉ cần Node 24 và Docker (`scripts/stack.mjs`). Repo chưa có công cụ sinh và cấp chứng chỉ.
- DR4: mTLS chạm 5 gRPC server, 17 chỗ tạo gRPC client, HTTP nội bộ và cấu hình stack. Các phần này thuộc 6 app do 5 người phụ trách (theo khảo sát code).
- DR5: Production phải giữ chế độ `loopback`.
- DR6: Quyết định phải rõ ràng, kiểm chứng được và đảo ngược được.

### Các phương án

**A. Chế độ `container` không TLS (được đề xuất; code đã trên main).**

- Tốt: mỗi container một địa chỉ; các service tìm nhau bằng Docker DNS (DR1).
- Tốt: Gateway không ở `data`; không container nào trên `services` có `NET_RAW` (V2, V4).
- Tốt: không sửa code nghiệp vụ; production vẫn bị chặn (DR5).
- Xấu: gRPC và HTTP nội bộ là plaintext.
- Xấu: gRPC giữa các service đi qua `data`, chung mạng với MinIO và Mailpit chạy root (V1, V2).

**B. mTLS ở tầng ứng dụng (hoãn; sẽ là ADR-12).**

- Cách làm: 5 gRPC server kiểm tra chứng chỉ client; một helper credentials dùng chung cho các gRPC client; một interceptor gắn `x-caller-service` với tên trong chứng chỉ; một job sinh CA và chứng chỉ cho từng app; giữ secret theo cặp.
- Tốt: mã hóa và xác thực gRPC giữa các service, kể cả trên `data`.
- Xấu: chạm code của mọi service, cần 5 người review (DR4).
- Xấu: PostgreSQL, AMQP, MinIO và SMTP vẫn plaintext. Service vẫn tin `actor_user_id`.
- Chi phí (ước lượng): khoảng 28–30 giờ công, khoảng 1–1,5 tuần đến khi merge.

**C. Sidecar proxy mTLS tự viết (bác bỏ).**

- Xấu: stack tăng lên 25 service Compose. Proxy bảo mật do nhóm tự viết.
- Xấu: chế độ `container` của PR #47 thành code không dùng.
- Nếu sau này cần service mesh thì dùng Envoy, không tự viết proxy.

**D. Quay lại namespace chung của PR #46 (bác bỏ).**

- Tốt: không cổng nào rời khỏi loopback của namespace chung.
- Xấu: mọi container chung một loopback, kể cả MinIO và Mailpit chạy root. Tiến trình root có `NET_RAW` ở bất kỳ container nào có thể đọc mọi traffic nội bộ (kiến thức chung, chưa đo trên stack của PR #46).
- Xấu: Gateway tới được database. Các service không có địa chỉ riêng (DR1).

**E. Cho phép chế độ `container` ở production khi chưa có TLS (bác bỏ).** Trái với DR5.

**F. Kubernetes với service mesh (ngoài phạm vi).** Môn học yêu cầu Docker Compose.

### Quyết định

Chọn A cho stack chấm điểm chạy trên một máy. Production và bản thử giữ chế độ `loopback`. Code tiếp tục từ chối chế độ `container` khi `NODE_ENV=production`. mTLS (B) chỉ làm khi gặp một điều kiện ở mục Điều kiện xem xét lại, và sẽ được ghi thành ADR-12.

### Hệ quả

Tốt:

- Mỗi app có container, image và địa chỉ riêng. Các service tìm nhau bằng tên qua Docker DNS.
- Gateway không phân giải và không tới được PostgreSQL, RabbitMQ, MinIO, Mailpit (V4).
- Traffic Gateway → service chỉ đi trên `services`. Mọi container trên `services` chạy uid 1000 với CapEff 0 (V2). So với PR #46, MinIO và Mailpit không còn ở cùng namespace với traffic này.
- Không đổi code nghiệp vụ. Nếu nhóm bác bỏ, stack có thể quay về mô hình của PR #46 (main tại `c116bc8`).

Xấu:

- gRPC và HTTP nội bộ là plaintext. Ai đọc được traffic trên mạng Docker thì đọc được secret, mật khẩu và token.
- gRPC giữa các service đi qua `data`, chung mạng với MinIO và Mailpit. Hai container này và job `migrate` chạy root có `NET_RAW` (V1, V2).
- 16 secret là bearer credential tĩnh. `stack init` sinh chúng một lần, không xoay vòng, và gửi theo mọi lời gọi. Đổi secret phải sửa tay (chưa kiểm thử) hoặc tạo lại `.local/stack`. Tạo lại cũng sinh lại mật khẩu database, nên phải xóa volume và mất dữ liệu.
- Ngoài stack, chế độ `container` bind `0.0.0.0` và chỉ bị chặn khi `NODE_ENV=production`. `pnpm dev` truyền mọi giá trị trong `.env` của app (`scripts/dev.mjs`). Chỉ biến `WOLFARI_*` kế thừa từ shell bị lọc (`appEnvironment` trong `scripts/config.mjs`).
- Credential RabbitMQ và MinIO dùng chung, và job `migrate` chặn cả stack (xem mục Giới hạn).

### Cách xác nhận

Các test sau chạy trong CI và giữ các giả định của ADR:

| Rào chắn | Test |
|---|---|
| Production từ chối chế độ `container` | `packages/common/src/internal-network.test.ts`: "refuses container mode in production, trial profile included", "starts a development app in container mode but never a production one" |
| App trong stack chạy `NODE_ENV=development` | `scripts/stack.test.ts`: "never runs a stack app in production mode" |
| Container hạ tầng chỉ nhận credential của nó | `scripts/stack.test.ts`: "gives each infrastructure container only its own credentials" |
| Không dùng namespace chung | `scripts/stack.test.ts`: "gives every container its own network address instead of a shared namespace" |
| Gateway không ở `data` | `scripts/stack.test.ts`: "keeps the Gateway off the data network" |
| Đúng 4 cổng publish, chỉ trên `127.0.0.1` | `scripts/stack.test.ts`: "publishes only the Gateway and infrastructure consoles, only on 127.0.0.1" |
| Chỉ 5 tên service nghiệp vụ được nhận | `scripts/stack.test.ts`: "accepts exactly the business services as internal targets in container mode" |
| Thiếu hoặc sai secret bị từ chối | `apps/finance-service/src/finance.grpc.test.ts`: "rejects %s metadata before invoking query service" |
| App chạy user không phải root | F1 trong `scripts/stack.test.ts`: stage `service` của `infrastructure/stack/Dockerfile` chạy `USER node`, và không app nào đặt `user:` |
| App không được tăng quyền | F2 trong `scripts/stack.test.ts`: app không đặt `privileged`, `cap_add`, `pid`, `ipc`, `userns_mode`, hay `network_mode` là `host`, `container:*` hoặc `service:*`. `cap_drop`, `security_opt` và `network_mode: none` vẫn được phép |

Trên stack đang chạy, các kiểm tra V1–V6 ở mục Kiểm chứng khi chạy xác nhận phần test không bao được. Chạy lại chúng trước mỗi buổi demo và sau mỗi lần nâng cấp Docker.

### Điều kiện xem xét lại

Mở lại ADR-11 khi có một trong các điều kiện sau:

- Stack chạy trên nhiều máy, hoặc trên máy dùng chung hay máy cloud.
- Có người dùng thật, dữ liệu thật hoặc khóa thanh toán thật.
- Thêm container vào `services` hoặc `data`, nhất là image bên thứ ba hay container chạy root.
- Một container được thêm `cap_add`, `privileged` hoặc mạng host.
- Giảng viên hoặc nhóm yêu cầu mã hóa traffic nội bộ.
- Chuyển sang Kubernetes.
- Nâng cấp Docker Engine hoặc Compose. Khi đó đo lại V1.

### Không làm

- Không publish cổng của service nghiệp vụ.
- Không đặt `WOLFARI_INTERNAL_NETWORK=container` trong `.env` của app ngoài stack.
- Không điền khóa thanh toán thật (live) của payOS hay MoMo vào stack.
- Không chạy stack trên máy dùng chung.
- Không mô tả traffic nội bộ của stack là đã được mã hóa.

### Mô hình mối đe dọa

Bảng xét theo vị trí của kẻ tấn công. "V1"–"V6" là kết quả đo ở mục Kiểm chứng khi chạy. "Kiến thức chung" là điều chưa đo trên stack này.

| | Vị trí kẻ tấn công | Tiếp cận được gì | Plaintext làm lộ gì | Biện pháp hiện có | Rủi ro còn lại |
|---|---|---|---|---|---|
| T1 | Máy khác trong LAN hoặc Internet | Không cổng nào. Mọi cổng chỉ publish trên `127.0.0.1` (V5) | Không gì | Bind `127.0.0.1`; không publish cổng service | Thấp. Tăng nếu ai đó publish thêm cổng |
| T2 | Tiến trình không root, hoặc container của project khác, trên cùng máy | Gateway và 3 console qua `127.0.0.1`. Docker Desktop cho container khác tới các cổng này qua `host.docker.internal`. Trên Linux chạy Docker trực tiếp, host có route tới IP container (kiến thức chung) | Không đọc được traffic trên bridge khi không có root (kiến thức chung). Mailpit UI không yêu cầu đăng nhập, nên đọc được email xác minh và đặt lại mật khẩu | Secret theo cặp cho mọi RPC; Gateway xác thực phiên; Docker tách các mạng bridge khác nhau | Thấp với gRPC. Email trong Mailpit đọc được: chấp nhận vì là công cụ demo |
| T3 | Root hoặc thành viên nhóm `docker` trên máy host | Mọi thứ: `docker exec`, file env trong `.local/stack`, bắt gói trên bridge | Mọi traffic nội bộ | Không có. TLS cũng không chặn được, vì kẻ này đọc được khóa | Chấp nhận, giống bản thử |
| T4 | Chiếm được một container app (uid 1000, CapEff 0, V2) | Cổng của service khác trên cùng mạng. Secret theo cặp của app đó, credential database của nó, credential RabbitMQ hoặc MinIO dùng chung nếu app có | Không bắt gói được vì không có `NET_RAW` (V2) | Danh mục bên gọi theo RPC; kiểm tra quyền fail-closed tại service sở hữu dữ liệu | Trung bình. Credential RabbitMQ và MinIO dùng chung cho phép động vào message và object của service khác. mTLS không đổi điều này. Tách user theo service là việc tiếp theo |
| T5 | Chiếm được container hạ tầng chạy root trên `data` (MinIO, Mailpit; job `migrate` khi đang chạy) | Mạng `data`: cổng gRPC của 5 service nghiệp vụ, PostgreSQL, RabbitMQ. Có `NET_RAW` (V2) | Không có secret thì bị `PERMISSION_DENIED` (V3). Với `NET_RAW` có thể thử man-in-the-middle tầng 2 trên `data`, ví dụ ARP spoofing (kiến thức chung, chưa kiểm thử). Khi đó lộ traffic database, AMQP, S3, SMTP và gRPC giữa các service kèm secret (V1). Không thấy traffic Gateway → service, vì traffic đó ở `services` | Secret theo cặp; không publish cổng service | Rủi ro chính còn lại. `cap_drop: [NET_RAW]` (giai đoạn 2) giảm rủi ro này. mTLS (B) đóng phần gRPC |
| T6 | Lấy được một secret theo cặp, ví dụ từ log hay bản sao `.local/stack` | Gọi đúng service nhận, với vai bên gọi đó, cho các RPC mà danh mục cho phép. Vẫn cần đường mạng tới service | Không áp dụng | Secret riêng theo cặp, 256 bit; danh mục RPC giới hạn phạm vi; `.local/stack` nằm trong `.gitignore` | Secret tĩnh, không xoay vòng. Còn dùng được cho đến khi tạo lại `.local/stack` |
| T7 | Chiếm được Gateway, hoặc lấy được secret của Gateway | Mọi RPC mà danh mục cho Gateway gọi, ở cả 5 service, qua `services` | Không áp dụng | Gateway không ở `data` (V4) | Cao. Service tin `actor_user_id` từ Gateway (trusted subsystem), nên kẻ tấn công đóng vai được mọi user. mTLS không đổi điều này |

### So sánh với các mô hình khác

| Tiêu chí | PR #46: namespace chung | Chế độ `container` (hiện tại) | Bản thử một máy | mTLS tầng ứng dụng (B) |
|---|---|---|---|---|
| Ai đọc thụ động được mật khẩu Gateway → Identity | Tiến trình root có `NET_RAW` ở bất kỳ container nào, vì mọi container chung loopback (kiến thức chung) | Chỉ root trên host. Không container nào trên `services` có `NET_RAW` (V2) | Root trên máy | Không ai thiếu khóa. Root trên host vẫn đọc được khóa |
| Ai mở được kết nối tới cổng service | Mọi container | Container cùng mạng (`services` hoặc `data`) | Mọi tiến trình trên máy | Container cùng mạng, nhưng phải có chứng chỉ client |
| Gateway tới được database | Có | Không (V4) | Có, qua loopback | Không |
| gRPC giữa các service đi qua | Loopback chung, plaintext | `data`, plaintext (V1) | Loopback của máy, plaintext | `data`, mã hóa |
| Tách secret giữa các app | Theo container, trừ RabbitMQ và MinIO | Theo container, trừ RabbitMQ và MinIO | Không: mọi app chung một tài khoản OS ([deployment/README.md](../../deployment/README.md)) | Như chế độ `container` |
| PostgreSQL, AMQP, MinIO, SMTP | Plaintext | Plaintext | Plaintext | Plaintext |
| Được dùng ở production | Không | Không (code chặn) | Có | Chỉ sau quyết định của nhóm |

### Môi trường và ranh giới tin cậy

| Môi trường | Chế độ | App bind | Ranh giới tin cậy | Mã hóa nội bộ |
|---|---|---|---|---|
| `pnpm dev`, CI | `loopback` | `127.0.0.1` | Máy dev hoặc runner CI | Không |
| Demo (`demo:*`) | `loopback` | `127.0.0.1` | Máy chạy demo | Không |
| Stack Compose (tài liệu này) | `container` | `0.0.0.0` trong container; máy host chỉ publish 4 cổng trên `127.0.0.1` | Docker host (VM của Docker Desktop) | Không |
| Bản thử, production | `loopback` | `127.0.0.1` | Một máy; mọi app chung một tài khoản OS | Không. Chỉ Caddy cung cấp HTTPS ở biên |

### Danh sách nghiệm thu cho nhóm

Nhóm chấp nhận ADR-11 khi đồng ý với mọi điểm sau:

- [ ] Trong một Docker host hoặc VM, gRPC và HTTP nội bộ không mã hóa. Tính bí mật dựa vào cách ly: không publish cổng service, cổng publish chỉ trên `127.0.0.1`, Gateway không ở `data`, Docker tách các mạng.
- [ ] Container nào cùng mạng cũng mở được kết nối tới cổng service, vì service bind `0.0.0.0`. Rào chắn là secret theo cặp và danh mục RPC.
- [ ] 16 secret là bearer credential tĩnh, không xoay vòng. Ai lấy được một secret thì đóng vai được bên gọi đó cho đến khi tạo lại `.local/stack`, việc này làm mất dữ liệu.
- [ ] gRPC giữa các service chạy trên `data` (V1), chung mạng với MinIO và Mailpit chạy root có `NET_RAW` (V2).
- [ ] Credential RabbitMQ và MinIO đang dùng chung. Việc tách theo service là việc tiếp theo.
- [ ] Chỉ Gateway gọi `ValidateSession`. Service tin `actor_user_id`, nên chiếm được Gateway là đóng vai được mọi user.
- [ ] Stack chỉ có dữ liệu tổng hợp: không người dùng thật, không dữ liệu cá nhân, không khóa thanh toán thật. Stack chạy `NODE_ENV=development` và không phải cấu hình production.
- [ ] Stack chỉ chạy trên máy của một thành viên hoặc người chấm, publish trên `127.0.0.1`, và được dừng sau demo.
- [ ] Production giữ chế độ `loopback`. Code chặn chế độ `container` ở production cho đến khi nhóm chấp nhận mTLS (ADR-12).
- [ ] ADR-11 chỉ thay điều kiện TLS của PR #46 cho stack chấm điểm.

### Kiểm chứng khi chạy

Đo ngày 12/12/2026, từ 18:28 đến 18:32 (giờ Việt Nam), trên commit `70126df`. Commit này có cùng cây file với main `0827a50`. Stack đã được khởi tạo từ trước, image lấy từ cache.

Phiên bản: Docker Desktop 4.95.0, Docker Engine 29.8.2, Docker Compose v5.6.0. Địa chỉ IP được cấp lại mỗi lần `up`, nên các IP dưới đây chỉ đúng cho lần đo này. Không giá trị secret nào được đọc hay in ra.

Khởi động và smoke test:

```sh
node scripts/stack.mjs up      # thoát 0 sau 65 giây; 11 container healthy, migrate thoát 0
node scripts/stack.mjs check   # PASS api-gateway http://127.0.0.1:3000/health/ready
```

Smoke test 7 bước (script tạm, không thuộc repo): 7/7 PASS trong 12,5 giây. Các bước: readiness; đăng ký và đăng nhập qua RabbitMQ → Automation → Mailpit; tạo trip và lời mời; tạo quỹ qua Saga Trip ↔ Finance; xác nhận đóng góp; tìm địa điểm của Travel; danh sách thông báo của Automation.

**V1: mạng của gRPC giữa các service.** Kết quả: `data`.

```sh
docker network inspect wolfari-stack_data wolfari-stack_services
node scripts/stack.mjs compose exec -T trip-workspace-service getent ahosts finance-service
node scripts/stack.mjs compose exec -T api-gateway getent ahosts finance-service
node scripts/stack.mjs compose exec -T trip-workspace-service cat /proc/net/tcp
```

- `data` là `172.26.0.0/16`, `services` là `172.27.0.0/16`. Cả hai là bridge, không phải `internal`.
- Từ Trip, `finance-service` trả về `172.26.0.8` (`data`). Từ Finance và Automation, tên của service khác cũng chỉ trả địa chỉ `data`. Mỗi truy vấn trả đúng một địa chỉ.
- Từ Gateway và Export Worker, `finance-service` trả về `172.27.0.5` (`services`).
- Kết nối đang mở sau smoke test: Trip → Identity, Finance → Trip và Automation → Identity, Trip, Finance đều trên `172.26.x` (`data`). Cả 5 kết nối của Gateway đều trên `172.27.x` (`services`).
- Một probe tạm (không thuộc repo) tạo rồi lưu trữ một trip qua API, nên Trip gọi Finance `GetTripLifecycleState`. Kết nối mở ra là `172.26.0.9 → 172.26.0.8:3204`, trên `data`.

**V2: user và capability.** Kết quả: 7 app không có `NET_RAW`; MinIO, Mailpit và `migrate` có.

```sh
node scripts/stack.mjs compose exec -T <service> grep -E '^(Uid|CapEff)' /proc/1/status
node scripts/stack.mjs compose run --rm --no-deps -T migrate grep -E '^(Uid|CapEff)' /proc/1/status
```

Lần đo dùng một script tạm đọc cùng các trường này của mọi tiến trình trong 11 container, cùng `docker inspect` cho cấu hình user và capability.

- 7 app chạy uid 1000 (`node`), CapEff `0000000000000000`.
- PostgreSQL chạy uid 70, RabbitMQ uid 100, đều CapEff 0.
- MinIO và Mailpit chạy uid 0, CapEff `00000000a80425fb`. Đây là bộ mặc định của Docker, có `NET_RAW`. Cả hai ở `data`.
- Job `migrate` chạy uid 0 với cùng bộ capability, cũng ở `data`.
- Không container nào có `cap_add`, `cap_drop`, `privileged`, `security_opt` hay no-new-privileges.

**V3: bên gọi không có secret.** Kết quả: `PERMISSION_DENIED` từ cả hai mạng.

```sh
node scripts/stack.mjs compose exec -T export-worker node - < <probe>                # chỉ ở services
node scripts/stack.mjs compose run --rm --no-deps -T migrate node - < <probe>        # chỉ ở data
```

`<probe>` là một script tạm (không thuộc repo). Nó dùng build `@wolfari/contracts` có sẵn trong image. Nó gọi Finance `GetFund` với caller `ApiGateway`, không có `x-service-secret` hoặc với một giá trị ngẫu nhiên. Nó cũng gọi Identity `GetProfiles` với caller `Trip`, không có secret.

- Cả 6 lời gọi trả code 7 `PERMISSION_DENIED`, "Caller is not authorized", sau 5–19 ms.
- Hai RPC đều chỉ đọc và dùng UUID ngẫu nhiên, nên không đổi dữ liệu.
- Container ở `data` tới được thẳng cổng gRPC của Finance và Identity. Chỉ secret chặn nó.

**V4: Gateway bị tách khỏi `data`.** Kết quả: không phân giải, không kết nối được.

```sh
node scripts/stack.mjs compose exec -T api-gateway getent hosts postgres   # tương tự với rabbitmq, minio, mailpit
```

- Cả 4 tên không phân giải được (`getent` thoát 2).
- Một probe TCP tạm chạy trong Gateway kết nối tới `172.26.0.4:5432`, `172.26.0.5:5672`, `172.26.0.2:9000`, `172.26.0.3:1025` và `172.26.0.8:3204` (Finance trên `data`). Cả 5 hết thời gian chờ sau 3 giây.
- Đối chứng: `finance-service:3204` kết nối được, qua `172.27.0.5` (`services`).

**V5: cổng publish.** Kết quả: đúng 4 cổng, đều trên `127.0.0.1`.

```sh
docker ps --filter label=com.docker.compose.project=wolfari-stack --format "{{.Names}}\t{{.Ports}}"
```

- Gateway `127.0.0.1:3000`, RabbitMQ `127.0.0.1:35672`, Mailpit `127.0.0.1:38025`, MinIO `127.0.0.1:39001`.
- `postgres` chỉ hiện `5432/tcp`. Đó là `EXPOSE` của image; `PortBindings` rỗng.
- 7 app không có cổng nào.

**V6: production từ chối chế độ `container`.** Kết quả: app dừng ngay khi khởi động.

```sh
node scripts/stack.mjs compose run --rm --no-deps -T -e NODE_ENV=production identity-service
```

- Sau "Starting Nest application...", app ghi lỗi `WOLFARI_INTERNAL_NETWORK=container is not allowed in production: no internal TLS` và thoát với mã 1.
- Thông báo này đến từ `packages/common/src/internal-network.ts`.

Cuối lần đo, `node scripts/stack.mjs down` dừng stack và giữ nguyên volume.
