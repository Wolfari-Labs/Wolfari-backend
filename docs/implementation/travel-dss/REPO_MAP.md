# Bản đồ repository và quy ước placement

## 1. Baseline đã kiểm

Nguồn: [Wolfari backend](https://github.com/Wolfari-Labs/Wolfari-backend/tree/a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f). Ngày đối chiếu 05/12/2026; local HEAD và remote `main` cùng `a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f`. Khi implementation bắt đầu, HEAD thực tế có quyền ưu tiên cho inventory; không ép repo quay về SHA này.

Baseline là pnpm monorepo: Node `>=24 <25`, `pnpm@10.34.5`, workspace `apps/*` và `packages/*`, NestJS/TypeScript, Vitest, PostgreSQL theo service. Repo chưa có `AGENTS.md` được track tại thời điểm kiểm. `.gitignore` có `docs/agents`, `.local/`, `.cache/`, env files; vì vậy pack dùng `docs/implementation/travel-dss/`.

## 2. Thư mục hiện có và nơi sửa

| Đường dẫn | Ownership và thao tác DSS |
|---|---|
| `apps/api-gateway/src/gateway-router.ts` | Dispatcher của REST; phải đăng ký route mới, không chỉ tạo một proxy file |
| `apps/api-gateway/src/recommendation-proxy.ts` và tests | Preview/Apply/Ignore cũ; bảo toàn wire compatibility |
| `apps/api-gateway/src/plan-proxy.ts`, `plan-items-proxy.ts` | Plan paths và integration liên quan |
| `apps/trip-workspace-service/src/planning/recommendation.service.ts` | Proposal/TTL/access/version/receipt/Apply; mở rộng typed ROUTE_ORDER |
| `apps/trip-workspace-service/src/planning/plan.service.ts`, `order-times.ts` | Plan guards và legacy reorder; không dùng nhánh clear times cho DS02 |
| `apps/trip-workspace-service/src/planning/location.service.ts`, `plan.projection.ts`, `travel.client.ts`, `plan.grpc.ts` | Planning facts, trusted snapshots, orchestration, projection và RPC |
| `apps/travel-intelligence-service/src/poi-catalog.ts`, `places.service.ts`, `places.grpc.ts` | Catalog query, provenance và selection payload |
| `apps/travel-intelligence-service/src/route.service.ts`, `route.grpc.ts` | GetRoute hiện tại; thêm matrix/leg adapter riêng, giữ contract cũ |
| `apps/travel-intelligence-service/src/recommendation.service.ts`, `recommendation.grpc.ts`, `dss/rules.ts` | Packing/dress code hiện có; `ALL` không đổi nghĩa |
| `packages/common/src/vn-provinces.ts`, `poi-taxonomy.ts`, `place-selection.ts` | Mã hành chính, taxonomy và selection metadata |
| `packages/common/src/structured-logger.ts`, `correlation.ts` | Logging/correlation sẵn có |
| `packages/contracts/proto/wolfari/trip/v1/trip.proto`, `travel/v1/travel.proto` | Wire types/RPC; additive evolution |
| `packages/contracts/src/generated/` | Output generator; không sửa tay |
| `packages/contracts/src/grpc.ts`, `trip-client.ts`, `validation.ts` | Transport/client/validation; map contracts đúng layer |
| `packages/contracts/catalog/rpc-v1.json` | RPC metadata/deadlines/callers |
| `docs/api/recommendations.openapi.json`, `plan.openapi.json`, `places.openapi.json`, `travel-route.openapi.json`, `runtime-inventory.json` | API schema và inventory; handler có thật mới ghi capability thực hiện |
| `apps/trip-workspace-service/migrations/`, `apps/travel-intelligence-service/migrations/` | Schema theo chủ sở hữu; append migration |
| `docs/database/SHA256SUMS.forward.txt`, `packages/database/src/index.ts` | Checksum/readiness cập nhật cùng schema |
| `scripts/poi/` | Bulk pipeline, matching, load, snapshots và gates |
| `scripts/trip-integration.mjs`, `scripts/database-integration.mjs` | Harness thực thi tests có DB cách ly |
| `.github/workflows/contracts.yml` | CI nền Linux/Windows + integration jobs |
| `deployment/`, `infrastructure/` | Cấu hình triển khai/DB; đọc target và quyền trước mutation |

`scripts/plan-integration.mjs`, `order-times-integration.mjs`, `provider-cache-integration.mjs`, `poi-overture-integration.mjs` chứa scenarios được harness gọi. Không mặc định chạy `node` từng file và coi exit 0 là đã thực hiện tests. Đọc entrypoint/import graph rồi dùng runner đã đăng ký.

## 3. Đường mới dự kiến

| Đường dẫn | Phase tạo | Quy tắc |
|---|---|---|
| `packages/dss-core/` | P1 types/config; P2 implementation | Pure domain/evaluator/search/temporal; không import generated protobuf hoặc NestJS |
| DSS handlers/adapters dưới `apps/travel-intelligence-service/src/` | P1 provider; P2 orchestration | Naming cụ thể theo convention repo, ghi mapping vào contract freeze |
| DSS preview/validation/Apply integration dưới Trip `src/planning/` | P1 metadata; P2 behavior | Reuse guards/transactions, không luồng Plan write cạnh tranh |
| DSS Gateway route/proxy/tests | P2 | Dispatcher và HTTP mapping phải thật sự gọi được |
| CLI/harness DSS dưới `scripts/` và phần data dưới `scripts/poi/` | P1–P3 | Registry ở COMMANDS; runtime không phụ thuộc crawler |
| Tài liệu dưới `docs/implementation/travel-dss/` | Bootstrap + cập nhật xuyên phase | Các context/state/evidence phải được track, trừ raw artifacts |

Không tạo thêm service, database, Redis/Kafka/Kubernetes hoặc vector DB làm prerequisite. Không cần rename cấu trúc repo để đặt module.

## 4. Những tương thích phải mang vào contract freeze

- Dedicated API: POST `/api/v1/trips/{trip_id}/recommendations/route-order` và POST `/api/v1/trips/{trip_id}/schedule-validation`. Matching của route recommendation hiện tại không tự bao phủ path nested mới.
- Apply hiện dùng `item_ids` và `expected_plan_version` trong body; `apply_request_id` đi qua `Idempotency-Key`. Item IDs hiện bị kiểm theo 24 ký tự hex. P1/P2 giữ wire này và map item của ROUTE_ORDER thành atomic group phía server; không tự thêm trường body cạnh tranh.
- Preview recommendation cũ có success status riêng; giữ tương thích. New DS02/DS04 dùng 200 theo master, errors được map rõ.
- GetRoute cũ có default DRIVING và giới hạn 2–25 coordinates. DS02 mới bắt buộc mode, có adapter/caps riêng; không nâng giới hạn cũ để dùng nó thay matrix.
- Snapshot quốc gia có một active pointer. Candidate sáu vùng phải preserve ngoài scope và null-region, giữ freshness/source timestamps; activation thêm baseline CAS.
- `pois` yêu cầu tọa độ non-null; thiếu tọa độ được quản lý ở staging/quarantine, không fake rows.
- `poi:gates` baseline report-only, kể cả lỗi cũng có thể exit 0. P1 phải tạo strict gate thật nối với activation.
- Số migration ở baseline Trip V007/Travel V006 chỉ là inventory, không là số được đặt sẵn cho PR sau.

## 5. Naming và độ bền artifacts

Task IDs: `P1-01`, `P2-04` hoặc subtask `P2-04a`. Run IDs: `DSS-<phase>-<task>-<UTC timestamp>-<suffix>`. Checkpoint IDs: `CP-<UTC timestamp>-<sequence>`. Dùng thời gian UTC có `Z` cho machine IDs; report cho người dùng ghi thêm timezone. Không dùng tên file chứa dấu cách cho artifacts cần link.

| Nội dung | Nơi lưu |
|---|---|
| Planning/spec/decisions/checkpoint summaries | `docs/implementation/travel-dss/` trong Git |
| Report Markdown đã lọc | `docs/implementation/travel-dss/evidence/<run-id>.md` |
| Tests/fixtures nhỏ có nhãn | Gần test code theo convention hoặc fixture dir được command freeze xác định |
| Raw source, Parquet/PBF, graph, HTTP payload lớn | `.local/dss/` hoặc kho artifact được cấu hình; có checksum/locator |
| Raw test/load logs | `.local/dss/runs/<run-id>/` hoặc CI artifact; Git chỉ giữ report/index |
| Credentials | Cơ chế env/secret sẵn có; không đưa vào pack/state/checkpoint |

`.local` là nơi làm việc, không tự có độ bền qua máy/runner. Handoff phải có artifact locator mà agent kế tiếp thực sự truy cập được hoặc recipe rebuild từ source pinned. Nếu artifact mất thì ghi NOT_AVAILABLE và rebuild đúng dependency; không khẳng định có thể resume một file chỉ tồn tại trên máy cũ.

## 6. Link index và baseline docs

Sau bootstrap, thêm link từ `docs/README.md` tới `implementation/travel-dss/README.md`, giữ toàn bộ index còn lại. Giữ ba DOCX và checksum của chúng. Master và original context trong pack là Markdown để agents dùng; khi một requirement cần xác minh, đọc đúng đoạn DOCX/code mà master trỏ tới, không sửa DOCX vì phase docs mới xuất hiện.

Những artifact design/report chưa được implementation tạo không được điền nhãn PASS. `design/README.md` liệt kê output cần tạo và owner phase.
