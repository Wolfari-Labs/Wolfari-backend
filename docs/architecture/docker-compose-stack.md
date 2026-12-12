# Chạy toàn bộ hệ thống bằng Docker Compose

`compose.stack.yml` khởi chạy toàn bộ backend Wolfari trên một máy bằng một lệnh. Stack gồm:

- 4 container hạ tầng: PostgreSQL, RabbitMQ, MinIO, Mailpit.
- 1 job migration.
- 7 ứng dụng, mỗi ứng dụng một container và một image riêng: API Gateway, Identity, Trip Workspace, Travel Intelligence, Finance, Automation, Export Worker.

Stack dùng cho chấm điểm, demo và kiểm thử thủ công. Đây không phải cấu hình production. Triển khai thử trên máy chủ vẫn theo [deployment/README.md](../../deployment/README.md).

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
| `services` | API Gateway, 5 service nghiệp vụ, Export Worker | REST và gRPC từ Gateway tới các service; gRPC giữa các service |
| `data` | 5 service nghiệp vụ, PostgreSQL, RabbitMQ, MinIO, Mailpit, job `migrate` | database, message broker, object storage, SMTP |

Gateway không nằm trong mạng `data`. Gateway không phân giải được tên `postgres`, `rabbitmq`, `minio`, `mailpit` và không mở được kết nối tới các cổng nội bộ của chúng. Mỗi service nghiệp vụ chỉ có credential của database của chính nó.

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

Production từ chối chế độ `container`: app dừng ngay khi khởi động. Lý do là gRPC và HTTP nội bộ chưa có TLS. Mỗi cặp gọi được xác thực bằng một shared secret riêng (ví dụ `GATEWAY_TRIP_SECRET`) nhưng không được mã hóa. Bản trước của tài liệu này (PR #46) đặt TLS cho gRPC nội bộ làm điều kiện để tách địa chỉ từng container. Chế độ `container` tách địa chỉ khi chưa có TLS, nhưng chỉ dành cho stack chạy trên một máy (code chỉ chặn chế độ này khi `NODE_ENV=production`): trên mạng Docker riêng của máy đó, mức bảo vệ này được coi là đủ cho chấm điểm và demo. Nhóm cần xác nhận cách hiểu này. Muốn dùng mô hình này cho triển khai thật thì vẫn phải bật TLS hoặc mTLS cho traffic nội bộ trước. Việc đó cần nhóm quyết định và chưa làm.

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

Muốn dùng provider thật (SearchApi, payOS, OSRM, Geoapify...), điền khóa vào `.local/stack/apps/<app>/.env` rồi chạy lại `node scripts/stack.mjs up`. Không commit các file này.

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

- Traffic nội bộ không mã hóa (xem mục Mô hình mạng).
- Không có OSRM trong stack. Tính tuyến đường cần `OSRM_PUBLIC_DEMO=true` (xem README, mục OSRM). Trong container, `OSRM_URL` mặc định `http://127.0.0.1:5001` trỏ vào chính container Travel, không tới OSRM chạy trên máy host.
- Export Worker mới là khung: container chạy và healthy nhưng chưa xử lý nghiệp vụ.
- Thanh toán thật (payOS, MoMo checkout) tắt cho đến khi được cấu hình rõ.
