# Registry commands — phân biệt baseline với deliverable cần tạo

## 1. Quy tắc dùng

Các lệnh dưới tính từ repo root. Kiểm package.json, script parser và target env ở HEAD trước sử dụng. `EXISTS_AT_BASELINE` nghĩa đã đọc script/đăng ký tại SHA baseline; không phải bằng chứng command đã chạy trong phiên implementation. `PLANNED` nghĩa phase phải tạo/đăng ký/kiểm trước khi dùng. P1/P2 cập nhật thêm implementation SHA và actual invocation, không xóa lịch sử trạng thái.

Không chạy lệnh sửa DB/data vào default target khi chưa biết target đó là gì. Không in `.env` hoặc URL có mật khẩu. Tên placeholder `<...>` phải được resolve từ config được giao; không gửi nguyên placeholder vào shell.

## 2. Commands đã có

| Lệnh | Mục đích / giới hạn |
|---|---|
| `git rev-parse HEAD` | HEAD thực tế; bổ sung branch/status/worktree inventory riêng |
| `git status --short` | Dirty/untracked inventory, không phải permission để xóa chúng |
| `git worktree list` | Tìm workspace đang có trước khi tạo thêm |
| `git diff --check` | Whitespace/patch check; không thay tests |
| `corepack pnpm install --frozen-lockfile` | Cài dependency theo lockfile; không update cả stack |
| `corepack pnpm build` | Workspace resolve dist; build trước suite cần dist |
| `corepack pnpm contracts:lint` | Proto/contracts lint |
| `corepack pnpm contracts:generate` | Mutation generated artifacts; review/commit output cùng source |
| `corepack pnpm contracts:check` | Reproducibility generated code |
| `corepack pnpm contracts:test` | Contracts tests |
| `corepack pnpm contracts:rest` | REST/OpenAPI coverage theo harness hiện có |
| `corepack pnpm test` | Unit suite; có thể chọn test files cho vòng sửa cục bộ |
| `corepack pnpm lint` | Lint |
| `corepack pnpm dev:test` | Launcher checks theo CI |
| `corepack pnpm db:test` | Harness DB; phải kiểm isolation/target trước chạy |
| `corepack pnpm trip:test` | Runner Trip integration và scenarios được import |
| `corepack pnpm dev:check` | Môi trường/toolchain; không thay runtime acceptance |
| `corepack pnpm db:status` | Inspect migration target đã xác định |
| `corepack pnpm db:migrate` | Mutation; dùng runner trên target đã được phép |
| `corepack pnpm poi:overture` | CLI bulk hiện có; đọc parser, pinned inputs và flags trước chạy |
| `corepack pnpm poi:snapshots --env <TRAVEL_ENV_PATH>` | List snapshot đúng target |
| `corepack pnpm poi:gates <SNAPSHOT_REF> --env <TRAVEL_ENV_PATH>` | Baseline report-only; không đủ điều kiện activate |
| `corepack pnpm poi:activate <SNAPSHOT_REF> --intake <INTAKE_DIRECTORY> --env <TRAVEL_ENV_PATH>` | Mutation pointer; chỉ dùng sau strict gate/CAS đã được thực thi |
| `corepack pnpm poi:prune --dry-run --env <TRAVEL_ENV_PATH>` | Inspect đề xuất prune; không xóa; retention/reference vẫn phải kiểm |
| `corepack pnpm trial:check` | Config/checksum của target trial; không chứng minh provider/API đã chạy |
| `corepack pnpm trial:health` | HTTP health; bổ sung actual Travel RPC/DSS checks |

`contracts:breaking` có trong package scripts; CI dùng `node scripts/ci-contract-breaking.mjs <base-ref>`. Kiểm ref/parser trong phiên thực hiện; không giả có remote/base ref khi chưa fetch hoặc repo shallow. Không đưa một ref mẫu vào report như lệnh thực đã chạy.

Các lệnh `demo:reset`, infra down/xóa volume, drop DB, prune thật hoặc restore là mutation có thể mất dữ liệu; chúng không phải bước bootstrap/resume mặc định của pack.

## 3. Commands cần implementation tạo

| ID / tên dự kiến | Owner | Input và kết quả bắt buộc | Trạng thái ban đầu |
|---|---|---|---|
| Strict data gate: mở rộng `poi:gates` với mode strict hoặc command tương đương | P1 | Candidate+base+manifests → report và exit khác 0 khi fail; nối activation path | PLANNED |
| Full-scope/resume/enrichment entrypoints | P1 | Source/scope/config revision + checkpoint → candidate/job receipts; freeze actual CLI trong design | PLANNED |
| `dss:test` | P2 | Core/policy/contract fixtures + independent checks; exits đúng, seed replay | `corepack pnpm dss:test` |
| `dss:integration:test` | P2 | Disposable PostgreSQL + service handlers; access/version/TTL/race/rollback | `corepack pnpm dss:integration:test` |
| `dss:acceptance` | P3 | Candidate thật+graph thật+test trips → bảng sáu vùng, nonempty Preview/Apply/read-back | Implemented · `scripts/dss/acceptance/run.mjs` |
| `dss:load` | P3 | Workload/config/hardware pinned → latency/budget/payload/capacity | Implemented · `scripts/dss/load/run.mjs` |
| `dss:resilience:test` | P3 | Isolated fault targets → outage/restart/resume/rollback evidence | Implemented · `scripts/dss/resilience/run.mjs` |
| `dss:release:check` | P3 | Release manifest+evidence index → fail closed nếu gate/input/hash không hợp lệ | Implemented · `scripts/dss/release/check.mjs` |

P1 không bắt buộc thêm một wrapper chỉ vì có tên ví dụ; có thể mở rộng CLI hiện tại nếu contract rõ và idempotency/resume/gates đúng. Khi chọn actual command name, cập nhật registry + phase references + help/tests cùng thay đổi. Các tên `dss:*` còn lại là convention để thống nhất; nếu đã có runner tương đương ở HEAD mới, map rõ thay vì tạo hai harness cạnh tranh.

Mỗi command mới có input validation, exit codes, artifact paths và hỗ trợ thực thi lại theo policy. Không làm `--help` có side effect. Commands chỉ kiểm release không được tự deploy/activate. CI PR không được tự tải lại toàn catalog hay gọi provider public hàng loạt; live/full-data gates chạy theo artifact/runner có cấu hình và được ghi trong manifest.

## 4. Mỗi lần chạy phải ghi gì

### Các entrypoint đã triển khai tại P1

| Lệnh | Kết quả và target |
|---|---|
| `node scripts/poi/dss-intake.mjs` và `node scripts/poi/dss-enrichment.mjs` | Tạo hoặc tiếp tục intake theo hash đầu vào và biên nhận nguồn. Tham số bắt buộc và cách reconcile có trong [runbook](evidence/P1-DATA-RUNBOOK.md). |
| `corepack pnpm dss:composite --intake <run-dir> --version <version> --env <travel-env>` | Đọc Parquet đã pin, tạo hoặc tiếp tục candidate inactive theo phiên bản và base đã ghi. |
| `corepack pnpm poi:gates <id> --strict --intake <INTAKE_DIRECTORY> --env <travel-env>` | Kiểm tra candidate trong transaction chỉ đọc. Lỗi làm tiến trình thoát khác 0. |
| `corepack pnpm dss:test` | Build core và chạy fixture nền, intake, giờ mở cửa, catalog, provider và scoped search. |
| `node --env-file=<isolated-env> scripts/dss/verify-selection.mjs <candidate-id>` | Kiểm tra Places → Trip snapshot trên PostgreSQL cách ly tại cổng 35432. Hai transaction được rollback sau kiểm tra. |

Theo `templates/EVIDENCE.md`: exact command với secrets đã redacted; cwd; target fingerprint; start/end; exit code; source SHA/dirty input hash; config+data+graph versions; artifact/checksum; assertion được chứng minh và hạn chế. Log quá dài dùng artifact có locator; Markdown report giữ kết luận và đoạn bằng chứng cần thiết.

Không gán PASS vì tool không in lỗi. Kiểm command có thực sự chạy cases dự kiến, không zero tests hoặc silently skipped. BLOCKED/NOT_RUN được báo rõ và không đạt required gate; runtime mock không thay live acceptance.

## Lệnh kiểm chứng Phase 3

| Lệnh | Target và biên nhận |
|---|---|
| `node scripts/dss/release/accounting.mjs --intake <existing-run> --raw <raw-overture-parquet> --manifest <pinned-manifest>` | Đọc file và DuckDB stage của release đã pin. JSON stdout gồm đối soát từng nguồn, category, vùng, field và hash. Exit khác 0 khi có sai lệch. |
| `corepack pnpm dss:acceptance --config <private-clone-config>` | Chỉ dùng bản sao PostgreSQL và OSRM self-host có label test, cổng loopback và manifest đã pin. Config ghi đường dẫn report mới trong .local. Kiểm Apply journal trước khi retry. |
| `corepack pnpm dss:load --suite engine` | Chạy worker và verifier với fixture ở biên cap; ghi latency, resource và hash trong .local/dss/artifacts/load. |
| `corepack pnpm dss:load --suite catalog --env <clone-env> --snapshot <clone-active-uuid>` | Đo search với bản sao full catalog, kiểm snapshot trước và sau. Xem `--help` để thêm phép đo route trên graph self-host. |
| `corepack pnpm dss:resilience:test` | Chạy trên namespace sinh riêng và fixture có nhãn. Build trước khi chạy vì harness dùng dist. |
| `corepack pnpm dss:release:check --manifest <release-json>` | Chỉ đọc. Kiểm toàn bộ gate, nguồn bằng chứng, SHA, dist, dữ liệu và graph. Exit khác 0 khi thiếu hoặc sai bằng chứng. |
