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

Lần build đầu tải dependency và build toàn bộ monorepo nên mất vài phút. Các lần sau dùng cache.

Sau khi đã chạy `node scripts/stack.mjs init`, có thể dùng Compose trực tiếp:

```sh
docker compose -f compose.stack.yml up -d --build --wait
```

## Thứ tự khởi động

1. `net` giữ network namespace chung, các cổng publish và ingress tới Gateway.
2. `postgres`, `rabbitmq`, `minio`, `mailpit` khởi động và chờ đến khi healthy.
3. `migrate` chạy migration của từng service, mỗi service dùng role riêng (`identity_app`, `trip_app`...), giống `pnpm db:migrate`. Sau đó job này thoát.
4. Năm service nghiệp vụ và Export Worker khởi động khi migration xong và hạ tầng healthy. Healthcheck gọi `/health/ready` của từng app (Export Worker gọi `/health/live`).
5. `api-gateway` khởi động sau khi cả 5 service nghiệp vụ healthy.

## Cổng trên máy host

Mọi cổng publish đều chỉ bind `127.0.0.1`.

| Thành phần | Mặc định | Biến để đổi |
|---|---|---|
| API Gateway (REST `/api/v1`) | `127.0.0.1:3000` | `STACK_GATEWAY_PORT` |
| Mailpit UI (email đã gửi) | `127.0.0.1:38025` | `STACK_MAILPIT_UI_PORT` |
| RabbitMQ Management UI | `127.0.0.1:35672` | `STACK_RABBITMQ_UI_PORT` |
| MinIO Console | `127.0.0.1:39001` | `STACK_MINIO_CONSOLE_PORT` |
| PostgreSQL (xem dữ liệu khi demo) | `127.0.0.1:35432` | `STACK_POSTGRES_PORT` |

Cổng Gateway trùng với `pnpm dev`, nên không chạy hai môi trường cùng lúc. Nếu cần chạy song song, đặt `STACK_GATEWAY_PORT` sang cổng khác. Môi trường demo (`demo:*`) dùng cổng `13000` và các cổng `1xxxx` nên không trùng.

## Mô hình mạng

Mọi container dùng chung network namespace của container `net`, giống một Pod trong Kubernetes. Mỗi ứng dụng vẫn là một container, một tiến trình và một image riêng, nhưng chúng gọi nhau qua `127.0.0.1`.

Lý do: gRPC nội bộ chưa có TLS. Vì vậy mọi service chỉ chấp nhận target `127.0.0.1:<port>`. Đây là ranh giới tin cậy có chủ đích, giống cấu hình single-host trial. Stack giữ nguyên ranh giới đó và không cần sửa code.

Docker publish cổng tới địa chỉ mạng của namespace, không tới loopback. Vì các app chỉ bind `127.0.0.1`, container `net` chạy [`infrastructure/stack/ingress.mjs`](../../infrastructure/stack/ingress.mjs) để chuyển tiếp TCP:

- `ingress.mjs` nghe `0.0.0.0:3080` trong namespace và chuyển tiếp tới Gateway `127.0.0.1:3000`.
- Cổng host `127.0.0.1:3000` trỏ vào cổng 3080 đó.

Nhờ vậy Gateway là ứng dụng duy nhất gọi được từ host. Các service nghiệp vụ không có cổng nào ra ngoài. Mọi request đi qua ingress, nên Gateway thấy địa chỉ client là `127.0.0.1`, giống khi chạy qua proxy của Vite ở môi trường dev. Rate limit theo IP vì vậy tính chung cho cả máy.

Muốn tách mỗi container ra một địa chỉ mạng riêng thì phải làm trước hai việc:

- bật TLS hoặc mTLS cho gRPC nội bộ;
- nới các kiểm tra loopback.

Đây là quyết định của nhóm, chưa thực hiện.

## Cấu hình và secrets

`node scripts/stack.mjs init` (cũng được gọi bởi `up`) sinh cấu hình vào `.local/stack/`. Thư mục này nằm trong `.gitignore`. Cấu hình được sinh bằng cùng hàm `initEnvironment` với `pnpm env:init`. Secret chỉ sinh một lần và được giữ khi chạy lại.

| File | Container dùng |
|---|---|
| `apps/<app>/.env` | container của app đó |
| `postgres.env`, `rabbitmq.env`, `minio.env` | đúng container hạ tầng tương ứng, chỉ chứa credential của nó |
| `migrate.env` | job `migrate` (5 `DATABASE_URL`) |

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

Xóa dữ liệu của stack là thao tác không hoàn tác được. Chỉ chạy khi chắc chắn:

```sh
docker compose -f compose.stack.yml down -v
```

## Giới hạn

- Không có OSRM trong stack. Tính tuyến đường cần OSRM riêng hoặc `OSRM_PUBLIC_DEMO=true` (xem README, mục OSRM).
- Export Worker mới là khung: container chạy và healthy nhưng chưa xử lý nghiệp vụ.
- Thanh toán thật (payOS, MoMo checkout) tắt cho đến khi được cấu hình rõ.
