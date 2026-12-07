# Giai đoạn 3 — Nghiệm thu sản phẩm, phát hành và vận hành

P3 dùng nhánh chung `integration/travel-dss-p2-p3`, với mục tiêu 3–5 commit theo milestone. Khi được phép merge vào main, giữ lịch sử milestone bằng merge commit theo [Git Workflow](../GIT_WORKFLOW.md).

**Vị trí trong repo:** `docs/implementation/travel-dss/phases/PHASE_3_VALIDATION_AND_RELEASE.md`  
**Mục tiêu:** chứng minh implementation từ giai đoạn 2 chạy đúng trên dữ liệu sáu địa bàn, chịu lỗi có kiểm soát, phát hành/khôi phục được và có đủ bằng chứng để duyệt.  
**Model mặc định:** Codex Astra 6.2, effort high.  
**Nguồn semantics:** [MASTER_STRATEGY.md](../MASTER_STRATEGY.md), đặc biệt mục 11–19; tài liệu giai đoạn không thay chiến lược.

## 1. Kết quả phải đạt

Một release candidate gồm code đã tích hợp, composite catalog đầy đủ scope, phiên bản enrichment/route graph, cấu hình được kiểm, evidence theo revision, runbook và gói duyệt. Nếu quyền triển khai và môi trường đích đã được cấp, agents thực hiện phát hành và xác minh runtime. Nếu chưa được cấp, hoàn tất mọi công việc chuẩn bị để người dùng chỉ cần duyệt gói cụ thể.

Phân biệt hai trạng thái kết quả:

| Trạng thái | Ý nghĩa |
|---|---|
| `READY_FOR_APPROVAL` | Các gate release candidate đã đạt trong môi trường cách ly tương ứng; còn quyết định phát hành vào target cụ thể. Không có nghĩa đã deploy. |
| `DEPLOYED_VERIFIED` | Có ủy quyền cho target, release đã chạy ở đó, ghi deployment receipt và kiểm runtime sau phát hành đạt. |

Nếu thiếu một gate bắt buộc thì không được gắn `READY_FOR_APPROVAL`. Trạng thái task/phase tổng thể theo [PHASE_GATES.md](../PHASE_GATES.md); ghi riêng readiness và deployment status để không nhầm phê duyệt với runtime.

Đây không phải pilot. Dữ liệu được đối soát trên toàn scope `01/22/31/46/48/79`; fixtures nhỏ dùng kiểm thuật toán. Không mở rộng enrichment ngoài sáu địa bàn, không thêm solver/ML/microservice và không chuyển nhiệm vụ thu thập, test hoặc sửa dữ liệu cho người dùng.

## 2. Đọc trạng thái trước khi làm

Đọc `../README.md`, `../AGENT_RULES.md`, `../RESUME_PROTOCOL.md`; sau đó `../state/STATUS.md`, `TASK_BOARD.md`, `HANDOFF.md`, `DECISIONS.md`, `EVIDENCE_INDEX.md`, `APPROVALS.md` và các run gần nhất trong `RUN_LOG.md`. Chỉ integrator cập nhật shared state; worker cập nhật artifact của task rồi gửi kết quả.

Kiểm các điều kiện vào giai đoạn:

1. Gate giai đoạn 2 có evidence truy xuất được, đúng code/config/data revisions và có review đã ghi nhận. Không suy từ câu “đã xong” trong chat.
2. Contracts mới, engine, Apply, DS04 fallback/pagination và command test cần thiết đã tồn tại. Nếu có thiếu sót, mở task sửa có phạm vi; không dựng lại giai đoạn 1/2 từ đầu.
3. Có candidate snapshot từ giai đoạn 1 hoặc successor có lineage; biết `base_active_snapshot_id`, manifest, scope/polygon/taxonomy/matching revisions và vị trí artifacts.
4. Có route graph/profile đã pin; biết modes thực sự được cấu hình. Mode chưa hỗ trợ phải được công bố đúng, không đổi nhãn car thành walking/cycling.
5. Có môi trường kiểm thử cách ly, đủ quyền tạo test trips và DB thử; không dùng Plan của người dùng làm fixture.
6. Biết phạm vi ủy quyền hiện có: local branch, môi trường thử, push/merge nếu đã cấp, target deploy và thao tác activation nếu đã cấp. Một mục chưa được phép không ngăn làm các mục khác.

Đọc HEAD và dirty tree thực tế. Kết quả dựa trên working tree chưa commit phải có base SHA + diff fingerprint + file hashes cần thiết; không gắn kết quả đó vào SHA sạch khác. Nếu HEAD đổi, chỉ tái kiểm các gate bị ảnh hưởng, rồi chạy release suite đầy đủ tại candidate cuối.

## 3. Ranh giới file và công việc

| Phạm vi | Đường dẫn cần đọc/sửa có kiểm soát |
|---|---|
| Release tests và adapters | `scripts/`, các tests trong `packages/dss-core/`, Travel/Trip/Gateway; dùng code đã có từ P1/P2 |
| CI | `.github/workflows/contracts.yml`, `package.json`, scripts test mới |
| Dữ liệu và gate | `scripts/poi/`, `data/poi/`, manifest candidate; raw lớn nằm ở artifact storage cấu hình |
| Migration/readiness | `apps/*/migrations/`, `docs/database/SHA256SUMS.forward.txt`, `packages/database/src/index.ts` |
| Deployment | `deployment/`, existing compose/systemd/config scripts; không thay topology toàn dự án |
| Hướng dẫn API | `docs/api/`, tài liệu handoff client của module; không tuyên bố đã triển khai frontend |
| Evidence | `docs/implementation/travel-dss/evidence/`; báo cáo Markdown gọn cùng link/checksum tới artifact lớn |

P3 được sửa bug phát hiện qua nghiệm thu. Mỗi sửa phải có regression case và rerun những gate liên quan. Shared contracts/migrations chỉ một integrator nhận ownership tại một thời điểm. Không sửa migration lịch sử hoặc expected output để hợp thức hóa behavior sai.

## 4. Backlog bắt buộc

Task IDs ổn định qua các phiên. Nếu một task đã đạt với evidence còn hợp lệ thì tái sử dụng; thêm task con cho phần thiếu, không tạo bản sao công việc chỉ vì đổi model hoặc phiên chat.

| ID | Công việc | Kết quả/bằng chứng |
|---|---|---|
| P3-01 | Reconcile HEAD, trạng thái P1/P2 và environment | Baseline run, dependency/evidence map, các delta cần kiểm lại |
| P3-02 | Đối soát full catalog và khả năng phát hành candidate | Counts/dispositions từng vùng; bảo toàn ngoài scope/null region; strict gate có exit code đúng |
| P3-03 | Kiểm chứng engine độc lập và hợp đồng | Fixture/property/enumerator report; traceability tới invariants |
| P3-04 | Kiểm giao dịch và lifecycle recommendation | Real PostgreSQL race/retry/version/TTL/rollback/NO_CHANGE report |
| P3-05 | Acceptance dữ liệu và route thật cho sáu địa bàn | Ít nhất một proposal không rỗng/địa bàn qua Preview→Apply→read-back; lineage evidence |
| P3-06 | Đo tải, budget, payload và cancellation | Catalog search + solver cap + 500-activity validation report; config/hash/hardware |
| P3-07 | Failure/degradation và khả năng tiếp tục | Provider outage, Trip temporal fallback, worker overload/restart, Plan CRUD report |
| P3-08 | Kiểm jobs cập nhật và telemetry | Refresh/resume/idempotency/freshness/log/metric evidence; runbook hữu hạn |
| P3-09 | Diễn tập migrate/activate/rollback/recovery | Upgrade test DB, CAS race, rollback code/data/graph; receipts và commands |
| P3-10 | Hoàn thiện CI và release manifest | Final candidate suite, artifact/config hashes, known limitations |
| P3-11 | Chuẩn bị gói duyệt, phát hành khi đã có quyền | Review package; nếu được ủy quyền, deployment receipt và runtime verification |
| P3-12 | Bàn giao vận hành và checkpoint cuối | State/evidence index/handoff, command resume/update/disable/rollback, các việc còn mở |

Các task P3-02/03/04 có thể chạy song song khi không dùng chung DB mutable hoặc file ownership. Acceptance/load/failure tests dùng namespace/config riêng hoặc khóa môi trường; không để một worker tắt OSRM của worker khác. Tổng số worker theo `AGENT_RULES.md` và khả năng môi trường.

## 5. P3-02 — Data gate toàn scope

Đối soát toàn bộ bản ghi nguồn của candidate, theo mỗi địa bàn × category × source. Ghi số accepted/merged/out-of-scope/excluded/quarantined; mọi source ID phải có disposition và mapping. Tổng lớn của một vùng không thay coverage của vùng khác.

Gate cứng gồm: schema sai; canonical IDs/source mappings bị mất hoặc trùng không hợp lệ; tọa độ giả; thiếu provenance/license bắt buộc; nâng chất lượng vượt evidence; candidate chưa nạp xong; ngoài scope bị thay đổi không được phép. `province_code null` thuộc tập baseline cần bảo toàn; dùng phép đối soát trên toàn baseline IDs, không predicate `NOT IN` làm rơi null.

Missing hours/duration/entrance giữ đúng trạng thái tại master: `UNKNOWN`, `NOT_FETCHED`, `NOT_AVAILABLE`, `PARSE_FAILED`, `CONFLICT` hoặc evidence tương ứng. Chúng được thống kê, không tự chặn snapshot. Không đổi các trạng thái này thành `SOURCE_SUPPORTED` để vượt tỷ lệ chất lượng.

Kiểm semantic checksum ngoài scope: bỏ surrogate PK/snapshot ID/copy timestamp, giữ business values, source mappings và timestamp nguồn. Copy không làm mới `fetched_at`. Temporary/permanent closure dùng đúng policy mới trong sáu vùng; Plan cũ vẫn truy xuất được identity/evidence cần thiết.

Trước phát hành, so candidate base với current active. Nếu base đã đổi, rebase/rebuild phần cần thiết và rerun delta/gates. Không activate candidate từ A lên trên B đang active chỉ vì candidate từng được duyệt. Refresh từ source release mới là quyết định version rõ; không bắt buộc tải lại một bộ dữ liệu chỉ vì P3 chạy ở phiên khác.

## 6. P3-03/P3-04 — Engine và Apply

### 6.1. Verifier độc lập

Verifier không import evaluator sản xuất. Enumerator TypeScript cho ca ≤ 8 lượt ghé dùng cùng semantics và independently tính feasibility/objective; lưu seed/case input để replay. So với baseline/current order khi cùng tập điểm/evidence. Không đòi heuristic đạt tối ưu toàn cục trên mọi ca; phải không vi phạm invariant và vượt các positive cases đã xác định có lịch đầy đủ.

Bộ ca phải bao gồm:

- Multi-window, last-admission, chờ mở cửa, duration không vừa, overnight, timezone host khác venue/Trip.
- Fixed anchors trong/ngoài available window; anchor thiếu route không được bỏ qua; không tự đặt giờ mặc định.
- Requested/new/existing occurrences; lặp cùng POI; typed reference mơ hồ bị chặn; scope hỗn hợp/legacy region resolver.
- Missing route khác zero route; directed matrix; graph/profile khác không reuse cache; stale trong/quá policy.
- Movable activity cuối cùng unplaced vẫn giữ reservation; untimed unselected context không bị biến mất.
- Separate `proposal_assessment` và `resulting_plan_assessment`; `ORDER_ONLY` không giả Plan đã nhận giờ mô phỏng.
- Search cutoff chỉ trả incumbent đã kiểm; mỗi input ID được giải trình; counts không tính context vào requested coverage.

### 6.2. Real PostgreSQL transactions

Kiểm qua handler/service code thật trên DB cách ly: Viewer preview được nhưng Apply bị chặn; membership thay trước Apply/replay; version race; TTL 30 phút ở đúng boundary; cùng key/fingerprint đồng thời; cùng key khác fingerprint; mất response rồi retry; CREATE không trùng; lỗi giữa mutation/outbox/receipt rollback toàn bộ.

Kiểm chọn chỉ ngày 2, chỉ ngày 1 có CREATE, chọn cả hai; numeric global positions không kéo theo group chưa chọn. Ràng buộc xuyên nửa đêm được gộp dependency group; chọn thiếu bị từ chối. Current Plan version/hash được xác nhận sau projection và trong transaction. Không HTTP/re-solve trong transaction.

`NO_CHANGE` vẫn APPLIED và có idempotency receipt, không tăng Plan version, không tạo `PlanUpdated` hay audit mutation giả. Retry outcome cũ trước kiểm version/TTL mới nhưng sau current permission check. Retention cleanup không hồi sinh proposal APPLIED.

Preview/Ignore/validation không sửa Plan. Packing/dress-code `ALL` giữ nguyên nghĩa; manual reorder legacy không bị đổi contract ngoài phạm vi.

## 7. P3-05 — Acceptance sáu địa bàn

Agent tự tạo các test trips cách ly, dùng canonical POIs thuộc `01`, `22`, `31`, `46`, `48`, `79`. Với mỗi địa bàn, chạy search→selection→snapshot→route matrix self-host→preview→independent check→Apply→read-back. Kiểm field status/provenance không bị mất giữa service boundaries.

Từng vùng phải có ít nhất một proposal không rỗng dùng record thật và route thật, với ít nhất hai routing nodes và một leg thực được dùng trong kết quả; một điểm không có chặng di chuyển không chứng minh route integration. Hours thiếu có thể dẫn tới conditional/INDETERMINATE đúng nhãn; không yêu cầu thu thập đủ giờ thực trước khi đạt. Duration policy có nhãn được sử dụng theo master. Nếu mode chưa cấu hình, chọn mode đã công bố hỗ trợ cho positive case và kiểm riêng unsupported-mode response.

Fixtures đầy đủ hours dùng để chứng minh thuật toán là bộ riêng, có nhãn `TEST_FIXTURE` trong DB test. Không sửa POI thật thành giờ tổng hợp để gọi acceptance là live-data. Không dùng sáu request chỉ trả lỗi/không có proposal để chứng minh đã phục vụ đủ sáu vùng.

Ghi một bảng mỗi vùng: candidate snapshot, source record IDs, graph/profile, response hashes, requested/scheduled/unplaced counts, quality labels, Apply outcome và Plan read-back. Không đưa JWT, server secret hay thông tin người dùng thật vào báo cáo.

## 8. P3-06 — Load, budgets và payload

Đo catalog search trên dataset full-scope và solver trên selected inputs riêng. Dùng các request dưới cap, đúng cap, vượt cap; cap theo master và constants đã freeze, không copy một bộ số khác vào test harness.

Đo warm/cold cache, tuần tự, concurrent, quá queue, client cancel và service restart. Ghi request count/concurrency/duration, latency p50/p95/max, success/429/timeout/partial counts, queue wait, provider latency, search steps/cutoff, CPU/RAM, payload bytes và event-loop behavior. Báo observed capacity, không suy từ máy thử thành cam kết cho mọi máy production. Có ít nhất một known-feasible fixture ở request cap của cấu hình đang kiểm, chạy dưới tải thấp, tạo incumbent/proposal không rỗng được verifier nhận. Không dùng toàn response lỗi/rỗng làm bằng chứng cap sử dụng được. Latency tách accepted-success/conditional khỏi 429/timeout/error; không gộp lỗi nhanh để làm p95 đẹp. Không yêu cầu mọi cap case phải COMPLETE hoặc tối ưu toàn cục.

Mặc định cần chứng minh được thực thi: route batch tổng 4s; search 750ms hoặc 20.000 evaluations, dừng theo ngưỡng tới trước; RPC 9s/8s theo remaining deadline; worker 1, queue 16, queue wait 250ms; overload 429 + Retry-After. Không cấp lại timeout đầy đủ mỗi retry. Nếu cấu hình chưa đạt workload, điều tra/profile/fix; thay cap/budget phải có decision/evidence được duyệt, không tự hạ workload hoặc bỏ input.

DS04 kiểm 500 activities có 124.750 cặp overlap khi tất cả intervals giao nhau. Test full totals, page 200/default và 500/max, stable cursor, TTL 10 phút, đổi Plan/draft và membership. Không trả toàn bộ rendered warnings qua gRPC rồi mới cắt tại Gateway; không dựng all-pairs route matrix cho DS04. Paging phải dùng pinned evidence, provider refresh không làm trang sau thay kết quả của cùng validation.

Capacity report ghi dung lượng raw/Parquet/DB/graph; peak build memory/disk và chỗ giữ active+candidate+rollback; cơ chế quota/throttle nếu nguồn có giới hạn. Agents đo và chuẩn bị lựa chọn tài nguyên nếu thực sự thiếu; người dùng không phải chạy benchmark thay.

## 9. P3-07/P3-08 — Suy giảm và vận hành

Tắt/timeout OSRM trong môi trường test: DS02 vẫn giải trình missing/stale theo policy; DS04 temporal tiếp tục chạy; Plan read/write vẫn hoạt động. Tắt Travel transport: DS02 trả lỗi capability rõ, Trip dùng temporal checker chung cho DS04. Kiểm HTTP liveness khác khả năng gRPC; readiness toàn Gateway không bị buộc phụ thuộc OSRM.

Kiểm logger/correlation, revision IDs, reason codes, cutoff, source errors và replay. Không ghi whole Plan/secrets. Metrics không dùng POI/trip ID làm nhãn nhiều giá trị. Feature flags tắt capability DSS không tắt Plan CRUD/temporal fallback cần thiết.

Jobs phải có checkpoint, revision, idempotency, finite retry và resume. Kiểm thực tế kill/restart một batch bằng test namespace: phát hiện completed chunks, tiếp tục phần thiếu, không tạo duplicate, không ghi đè evidence tốt bằng null do fetch lỗi. Lịch refresh theo master: release check hằng tuần, official hours 30 ngày, retry unknown 7 ngày, transient retries tối đa 3 với backoff/jitter, default mỗi host 1 inflight và 1 request/giây hoặc policy nguồn chặt hơn.

Triển khai schedule bằng cơ chế job/CLI phù hợp hạ tầng repo. Runbook ghi job đã được cài ở target nào, cách kiểm last success/checkpoint và disable; một entry trong Markdown không chứng minh timer đã chạy. Nguồn blocked bởi quyền/CAPTCHA được báo cáo và giữ missing state; không chuyển thành việc người dùng phải curation.

## 10. P3-09 — Migration, activation và rollback

Diễn tập trên DB/môi trường cách ly từ schema trước thay đổi tới final candidate. Kiểm SQL checksum/forward manifest/readiness; migrations đã chạy không bị chạy lại khi resume. `db:test` và test harness riêng không được nhắm vào trial/user DB. Không chạy `demo:reset`, xóa volume hoặc restore đè môi trường đang có dữ liệu để sửa một gate.

Activation phải dùng strict gate và CAS `base_active_snapshot_id`; dựng test race A→B rồi thử publish candidate từ A, phải từ chối. Bootstrap `base=null` chỉ hợp lệ khi thực sự chưa có active; DB read lỗi không tương đương null.

Runbook riêng cho module tại `docs/implementation/travel-dss/design/OPERATIONS_RUNBOOK.md` cần tự đủ. `deployment/README.md` có tham chiếu operator runbook nằm ngoài repo; thiếu file đó không cho phép bịa target/command. Agent dùng files deployment hiện có và cấu hình được giao để hoàn thiện runbook, chỉ báo blocker nếu thực sự thiếu thông tin target cần thiết.

Diễn tập rollback ba lớp: code/config; catalog/enrichment; route graph/cache namespace. Kiểm Plan đã Apply vẫn giữ, proposal evidence không bị mất, cấu hình trước tương thích schema additive. Rollback không tự undo chỉnh sửa của người dùng. Prune chỉ sau retention/reference checks; mặc định chạy dry-run và báo candidate deletion, không xóa recovery data để giảm disk mà chưa duyệt.

Lưu step journal cho mutation: target fingerprint, before state, intended action, operation ID và after receipt. Nếu phiên ngắt giữa migrate/activate/deploy, đọc trạng thái external trước khi chạy lại; timeout không chứng minh action chưa xảy ra.

## 11. Commands và giới hạn sử dụng

Tất cả lệnh dưới chạy từ repo root. Đọc [COMMANDS.md](../COMMANDS.md), xác nhận `package.json`, help/parser và target env tại HEAD; command registry từ P1/P2 có quyền ưu tiên nếu implementation đã có tên được freeze tương đương. Không thêm alias trùng chỉ để khớp một tên ví dụ. `TO_CREATE/VERIFY_AT_HEAD` trong bảng nghĩa command PLANNED đến khi code thực sự tồn tại và được kiểm.

| Command | Trạng thái tại baseline / cách dùng |
|---|---|
| `corepack pnpm build` | Đã có; build workspace trước tests dùng dist. |
| `corepack pnpm contracts:lint` | Đã có; kiểm proto/contracts. |
| `corepack pnpm contracts:check` | Đã có; generated artifacts đúng source. |
| `corepack pnpm contracts:test` | Đã có; tests contracts. |
| `corepack pnpm contracts:rest` | Đã có; REST/OpenAPI gate, thêm endpoints mới vào coverage. |
| `corepack pnpm test` | Đã có; full unit suite final candidate. |
| `corepack pnpm lint` | Đã có. |
| `corepack pnpm db:test` | Đã có; harness DB cách ly, đọc implementation trước sử dụng. |
| `corepack pnpm trip:test` | Đã có; trip integration, không thay DSS tests mới. |
| `corepack pnpm dev:test` | Đã có; giữ CI nền. |
| `corepack pnpm poi:snapshots --env <TRAVEL_ENV_PATH>` | Đã có; inspect target được phép, không in file env. |
| `corepack pnpm poi:gates <SNAPSHOT>` | Baseline chỉ report/exit0; không đủ strict gate. Kiểm phần P1 đã sửa trước dùng. |
| `corepack pnpm poi:activate <SNAPSHOT> --env <TRAVEL_ENV_PATH>` | Mutation đã có; chỉ dùng sau strict gate+CAS đã triển khai và có ủy quyền đúng target. |
| `corepack pnpm poi:prune --dry-run --env <TRAVEL_ENV_PATH>` | Đã có; chỉ xem đề xuất, retention/reference policy vẫn phải kiểm. |
| `corepack pnpm trial:check` | Đã có; kiểm config/checksum, không chứng minh runtime. |
| `corepack pnpm trial:health` | Đã có; HTTP health, chưa đủ bằng chứng RPC DSS. |
| `corepack pnpm dss:test` | TO_CREATE/VERIFY_AT_HEAD; expected từ P2. |
| `corepack pnpm dss:integration:test` | TO_CREATE/VERIFY_AT_HEAD; expected từ P2, real PostgreSQL. |
| `corepack pnpm dss:acceptance` | TO_CREATE/VERIFY_AT_HEAD; six-region acceptance trên test trips. |
| `corepack pnpm dss:load` | TO_CREATE/VERIFY_AT_HEAD; load/budget/payload. |
| `corepack pnpm dss:resilience:test` | TO_CREATE/VERIFY_AT_HEAD; fault/resume/rollback harness cách ly. |
| `corepack pnpm dss:release:check` | TO_CREATE/VERIFY_AT_HEAD; đọc manifests/evidence và fail closed khi gate thiếu. |

Các placeholder trong command không phải giá trị thực; agent resolve từ state/config được phép trước khi thực thi. Lệnh test chạy không có đủ môi trường ghi `NOT_RUN` hoặc `BLOCKED` đúng lý do, không thay bằng unit mock rồi gắn nhãn runtime. CI Linux/Windows hiện có được giữ; DB/live-provider/data jobs ở runner phù hợp, không bắt toàn catalog tải lại trong mọi PR.

## 12. Gate giai đoạn 3 và gói duyệt

| Gate | Phải có |
|---|---|
| G3-DATA | Full-scope disposition/mapping, outside/null-region preservation, strict candidate gate, lineage/CAS |
| G3-ENGINE | Independent verifier, positive cases, full accountability, không hard violation bị che |
| G3-TX | PostgreSQL concurrency/version/TTL/replay/NO_CHANGE/rollback đúng |
| G3-RUNTIME | Nonempty real-data+real-route acceptance cả sáu địa bàn, missing cases đúng nhãn |
| G3-LOAD | Caps/budgets/cancellation/paging/overload đúng, đo capacity với candidate cụ thể |
| G3-OPS | Failure path, finite jobs/resume, migration/activation/rollback, runbook và observability |
| G3-RELEASE | Final artifact/config/data/graph hashes, CI và evidence hợp lệ, không gate bắt buộc NOT_RUN |

Gate tổng G3 theo `PHASE_GATES.md`. Mọi report ghi command thật, start/end time với timezone, exit code, code SHA/diff fingerprint, environment target, data/graph revisions, output hash/path, kết luận và giới hạn. Ghi `FAIL` và `NOT_RUN` trung thực. Một gate PASS cũ vẫn hữu ích nhưng không tự chứng minh revision mới.

Gói duyệt gồm: vấn đề đã giải quyết; diff hành vi; gate matrix; API examples; counts/quality từng địa bàn; capacity/cost thực đo; known limitations; manifest; target/authorization; lệnh phát hành chính xác; stop/rollback conditions và checkpoint. Không xuất secret. Con người duyệt package, agents tiếp tục thực hiện các bước đã được ủy quyền mà không hỏi lại từng command thường lệ.

## 13. Nếu phiên bị ngắt trong P3

Tuân thủ `RESUME_PROTOCOL.md`. Trước long-running job hoặc external mutation, ghi intent/checkpoint; sau bước có kết quả thì ghi receipt/evidence trước khi chuyển bước. Không dựa vào PID từ máy/phiên cũ nếu chưa xác nhận process identity.

Khi quay lại:

1. Đọc state và ownership; kiểm HEAD, dirty diff, worktrees và task lease.
2. Đối chiếu manifest, artifact checksums và trạng thái process/job/container của đúng target.
3. Với outcome chưa biết, kiểm `schema_migrations`, active snapshot, deployment artifact/health hoặc Apply receipt thích hợp trước retry.
4. Reuse completed artifacts/evidence còn hợp lệ; replay failed/unknown step với cơ chế idempotent sau khi xác định rõ trạng thái.
5. Ghi reconcile decision và next safe command; tiếp tục task hiện tại. Không đổi release candidate hoặc tải lại nguồn vì lịch sử chat ngắn đi.

Nếu cần xhigh, dùng cho task có mâu thuẫn invariant/concurrency, dependency qua ngày hoặc bug không giải được sau vòng tái hiện/profile cụ thể. Trước chuyển model ghi failing case, evidence và quyết định đang mở. Đổi effort không reset phase, trạng thái hay phạm vi.

## 14. Bàn giao cuối

Agent gửi báo cáo tiếng Việt gọn: target state đạt, candidate revision, gate matrix, artifacts chính, hạn chế còn lại, approval nào đã có/chưa có, deployment đã thực hiện hay chưa, và checkpoint tiếp tục. `state/STATUS.md`, `HANDOFF.md`, `EVIDENCE_INDEX.md` phải khớp báo cáo.

Hoàn thành backend không đồng nghĩa frontend đã có UI. Bàn giao contracts/examples thể hiện source, fetched_at, stale, missing, conditional và Apply errors. Không yêu cầu người dùng kiểm tay UI hoặc thu thập POI để thay cho gates backend.
