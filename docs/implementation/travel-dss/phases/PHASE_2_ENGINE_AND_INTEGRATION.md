# Giai đoạn 2 — Engine DSS và tích hợp vào Wolfari backend

P2 dùng nhánh chung `integration/travel-dss-p2-p3`, với mục tiêu 5–7 commit theo milestone. Khi được phép merge vào main, giữ lịch sử milestone bằng merge commit theo [Git Workflow](../GIT_WORKFLOW.md).

> Đường dẫn đích: `docs/implementation/travel-dss/phases/PHASE_2_ENGINE_AND_INTEGRATION.md`.
> Đây là tài liệu giao việc. Trạng thái thực nằm trong `../state/STATUS.md`, không nằm trong tiêu đề tài liệu.
> Baseline đã khảo sát: `a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f`. Agent phải đọc HEAD hiện tại trước khi sửa.

## 1. Kết quả phải đạt

Hoàn thành luồng backend hoạt động thực: Member gửi yêu cầu → Gateway → Trip lấy snapshot có quyền/version → Travel lấy evidence và chạy DSS → Trip lưu proposal → người có quyền chọn nhóm thay đổi → Apply nguyên tử → đọc lại đúng Plan. Đồng thời có schedule validation cho Plan/draft và temporal fallback khi Travel không sẵn sàng.

Giai đoạn này tạo engine và tích hợp sản phẩm, không phải một notebook hoặc hàm tối ưu tách khỏi hệ thống. Kiểm thử unit, contracts và giao dịch PostgreSQL thật nằm ngay trong giai đoạn 2. Giai đoạn 3 tiếp tục nghiệm thu release trên toàn scope, tải, vận hành và phát hành; không chờ tới giai đoạn 3 mới phát hiện lỗi Apply.

Nguồn quyết định cao nhất của bộ triển khai là [MASTER_STRATEGY.md](../MASTER_STRATEGY.md) cùng các điều chỉnh đã được phê duyệt có ghi tại [DECISIONS.md](../state/DECISIONS.md). File này triển khai các mục 4–5, 11–17 của master. Không tự mở lại lựa chọn kiến trúc hoặc tạo hướng thuật toán khác.

## 2. Đọc trước khi làm, kể cả khi đang tiếp tục phiên

Đọc theo thứ tự:

1. `AGENTS.md` ở root và mọi instructions áp dụng cho các đường dẫn sắp sửa.
2. [README](../README.md), [AGENT_RULES](../AGENT_RULES.md), [RESUME_PROTOCOL](../RESUME_PROTOCOL.md).
3. [STATUS](../state/STATUS.md), [HANDOFF](../state/HANDOFF.md), [TASK_BOARD](../state/TASK_BOARD.md).
4. [DECISIONS](../state/DECISIONS.md), [APPROVALS](../state/APPROVALS.md), [EVIDENCE_INDEX](../state/EVIDENCE_INDEX.md) và evidence của G1/task đang nhận.
5. Master, [REPO_MAP](../REPO_MAP.md), [PHASE_GATES](../PHASE_GATES.md), file giai đoạn này.
6. Chỉ những file code, test và tài liệu nguồn liên quan tới task đã chọn. Không đọc lại toàn bộ log dài hoặc tải lại toàn dataset nếu manifest/checksum hiện có vẫn hợp lệ.

Nếu đây là phiên mới, thực hiện reconciliation trước khi chọn task. Nếu đây là phiên bị ngắt, không coi task `IN_PROGRESS` là chưa có code và không coi `DONE` là bằng chứng tự đủ: đối chiếu commit/diff, artifact, hash, test run và dependency trước khi quyết định tiếp tục hay chạy lại.

## 3. Điều kiện đầu vào từ giai đoạn 1

### 3.1. G1 phải có kết quả đối chiếu được

Tối thiểu phải có:

- Domain/contract baseline: occurrence identity, snapshot, evidence/status, scope, route matrix, recommendation type, Apply group và response/error mapping đã chốt tại `design/CONTRACT_FREEZE.md`, `design/DATA_MODEL.md`, `design/PROVIDER_CAPABILITIES.md`. Đây là outputs G1 thực, không phải file mẫu được coi là đã hoàn thành.
- Additive schema cần thiết; migration/checksum/readiness đã kiểm, không sửa migration lịch sử.
- Chuỗi planning facts và provenance hoạt động từ catalog tới SelectedLocation/snapshot; legacy user overrides được bảo toàn.
- Region resolver dùng mapping/polygon đã pin; scope sáu mã thống nhất.
- Matrix adapter đúng mode/profile/graph, nullable directed durations, cache/deadline và nhãn stale/mock đã có kiểm thử.
- Candidate dữ liệu sáu vùng đã có manifest và report toàn scope; production chưa cần activate để viết/chạy engine trên môi trường cách ly.
- Bộ fixture và thiết kế verifier độc lập để giai đoạn 2 mở rộng; có fixture đủ dữ liệu và thiếu dữ liệu.
- Evidence G1 liên kết tới commit, source/data revisions và commands thực chạy.

G1 có thiếu sót thì sửa đúng phần thiếu, ghi task/impact và evidence. Không tự đánh G1 PASS, không dựng lại toàn giai đoạn 1 chỉ vì bắt đầu một phiên hoặc branch khác. Các task core thuần có thể tiếp tục khi một dependency môi trường bị chặn, nhưng G2 không được thông qua nếu integration bắt buộc còn `NOT_RUN`.

### 3.2. Phân biệt fixture và dataset

Unit/property tests dùng fixture tổng hợp có nhãn, nằm trong test scope. Integration dùng DB cách ly. Không sửa dataset production để có một fixture thuận lợi. Không đợi mọi POI có giờ mở cửa thật mới triển khai thuật toán. Null/unknown là input hợp lệ được xử lý theo master.

## 4. Ranh giới source và ownership

Các đường dẫn dưới đây tồn tại tại baseline, trừ những hàng ghi rõ **tạo mới**. Khi HEAD đổi, cập nhật repo delta và giữ phân chia trách nhiệm.

| Phần | Đường dẫn/điểm đọc | Việc cần thực hiện |
|---|---|---|
| Pure core | `packages/dss-core/` — package mới từ G1 | Domain, temporal checker, evaluator, search, reason rendering thuần; không import NestJS, DB, HTTP hay generated proto. |
| Trip snapshot/preview | `apps/trip-workspace-service/src/planning/recommendation.service.ts`, `plan.projection.ts`, `travel.client.ts` | Snapshot đầy đủ, typed route-order proposal, version/access checks, evidence/hash, dedicated client RPC. |
| Trip Apply | `recommendation.service.ts`, `plan.service.ts`, `plan.events.ts`, `../trip-common.ts` | Giữ cơ chế lock/receipt/outbox hiện có; thêm mutation path giữ giờ và typed group operations. |
| Legacy reorder | `planning/order-times.ts`, `order-times.test.ts`, `plan.service.ts` | Đọc để hiểu hành vi clear times; không gọi nguyên branch này từ DSS hoặc sửa contract manual ngoài scope. |
| Trip RPC | `planning/plan.grpc.ts`, service module hiện có | Register handler và mapping lỗi; module mới nếu cần nhưng không tạo service mới. |
| Travel | `apps/travel-intelligence-service/src/recommendation.service.ts`, `recommendation.grpc.ts`, `route.service.ts`, `app.module.ts`, `main.ts` | Giữ packing/dress code; thêm route-order/schedule orchestration và controllers được đăng ký thật. |
| Travel DSS | `apps/travel-intelligence-service/src/dss/` | Nơi đặt adapters/orchestration mới phù hợp; `rules.ts` hiện có phục vụ packing/dress code, không trộn engine mới vào rule cũ. |
| Gateway | `apps/api-gateway/src/recommendation-proxy.ts`, `trip-client.ts`, `gateway-router.ts`, `trip-http.ts` | Route matching, validation, error envelope, deadline catalog và endpoint mới. |
| Contracts | `packages/contracts/proto/wolfari/{trip,travel}/v1/*.proto`, `packages/contracts/catalog/rpc-v1.json`, `docs/api/` | Đồng bộ proto/generated/REST/runtime inventory/tests. Không sửa generated code bằng tay. |
| Verification | `vitest.config.ts`, tests cạnh source, `scripts/trip-integration.mjs` và các scenario modules | Test engine, API, PostgreSQL thật, kiểm regression liên quan. |

Integrator giữ quyền sửa shared contracts, migration numbering, root package/lockfile và trạng thái chung. Worker nhận owned paths rõ ràng, dùng worktree/branch riêng theo AGENT_RULES. Worker không cùng sửa recommendation service hoặc proto trong một checkout. Báo cáo worker là đầu vào review, không tự là bằng chứng G2 PASS.

## 5. Thứ tự công việc và phụ thuộc

Các task có thể chia nhỏ tiếp nhưng phải giữ ID cha và acceptance. Task không được coi DONE chỉ vì code tồn tại; cần evidence phù hợp. Trạng thái dùng đúng enum trong AGENT_RULES/TASK_BOARD.

| Task | Nội dung | Phụ thuộc | Bằng chứng tối thiểu |
|---|---|---|---|
| P2-01 | Reconcile G1, HEAD, working tree và frozen contracts | G1 | Delta report, task ownership, evidence còn hiệu lực/đã vô hiệu được ghi rõ |
| P2-02 | Temporal model, duration policy, normalized windows, domain validation | P2-01 | Unit fixtures thời gian/precision/timezone/duration và import-boundary check |
| P2-03 | Evaluator PASS/FAIL/UNKNOWN, reservations, feasibility/completeness | P2-02 | Checked/conditional/unplaced cases; verifier không reuse evaluator |
| P2-04 | Replay, nearest-feasible, regret-2, relocate/swap, objective/cutoff | P2-03 | Positive reorder fixtures; incumbent không kém baseline theo objective |
| P2-05 | Travel orchestration, worker pool, matrix/evidence/deadline | G1 matrix + P2-04 | Handler tests, cancellation/queue tests, không HTTP trong heuristic |
| P2-06 | Trip trusted snapshot, preview receipts và hash/version race | P2-01 + P2-05 | API/PG preview không đổi Plan; concurrent version/access change đúng |
| P2-07 | Logical Apply groups, dependency closure, resulting Plan projection | P2-03 + P2-06 | Partial group/global position/reservation/cross-day fixtures |
| P2-08 | Transaction Apply, replay, permissions, NO_CHANGE, retention | P2-07 | PostgreSQL concurrency/rollback/outbox/receipt assertions |
| P2-09 | DS04 Plan/draft, pinned pagination, mode/adjacency, temporal fallback | P2-02 + G1 schema/matrix | Nested/touching/35-minute cases, paging/cursor, Travel unavailable |
| P2-10 | Gateway/RPC/OpenAPI/runtime inventory và backwards compatibility | P2-05..P2-09 | HTTP→gRPC→DB acceptance, generated checks, legacy regressions |
| P2-11 | Independent verification, meaningful property tests, defect repair | Khởi động từ P2-02; chốt sau P2-10 | Verifier report, seeds/repro fixtures, PG test report theo SHA |
| P2-12 | G2 review, handoff giai đoạn 3 | Các task bắt buộc | Gate report, executable commands, current state, known limitations |

Trật tự này là phụ thuộc kỹ thuật. Không tạo một pilot dữ liệu riêng trong giai đoạn 2 và không trì hoãn tất cả kiểm chứng tới P2-11.

## 6. Core và evaluator cần triển khai đúng gì

### 6.1. Danh tính và phạm vi

- Existing occurrence dùng `activity_id`. New visit dùng `selected_location_id` cùng occurrence key và explicit create intent, sau đó có `candidate_visit_id` do Trip cấp.
- Duplicate existing activity reference là validation error. Hai lượt ghé cùng POI hoặc cùng tọa độ vẫn là hai occurrences nếu input thể hiện ý định đó.
- Requested IDs hợp lệ phải được giải trình đúng một lần: scheduled, retained_fixed hoặc unplaced. Không silent filter vì thiếu coordinates/hours hoặc vì candidate ngoài scope.
- Context ngoài selection không thành activity mới được Apply. Timed context là immutable anchor. Untimed context giữ relative order/barrier và uncertainty.
- Resolve region theo G1; explicit scope ngoài sáu mã trả lỗi, requested candidate ngoài scope trả reason và giữ ID. Không cắt graph đường theo sáu polygon.

### 6.2. Thời gian và duration

Dùng integer milliseconds thống nhất theo precision API. Route seconds được đổi đơn vị có quy tắc; chỉ làm tròn khi hiển thị. Plan instants là UTC; ngày/window theo Trip timezone; giờ địa điểm theo venue timezone, mặc định `Asia/Ho_Chi_Minh` trong sáu vùng. Cùng fixture chạy ở host UTC và host Việt Nam phải cho cùng kết quả.

Timed activity mặc định FIXED. Duration của nó là `end-start`; không lấy duration estimate để sửa interval. Timed activity được phép movable vẫn giữ duration cũ nếu không có explicit override. Flexible/untimed dùng thứ tự nguồn đúng master: override → valid stored → POI estimate → taxonomy policy → `NEEDS_DURATION`.

Copy bảng `dss-duration-v1` từ master vào một policy source duy nhất có test. Không tạo bản rút gọn khác trong Gateway/Trip/Travel. Không tự áp duration cho nhóm master đã loại khỏi automatic fallback. Duration estimate luôn có source/version trong preview và dữ liệu được Apply.

Opening windows có thể nhiều ca, qua nửa đêm, ngoại lệ hoặc last-admission. Một visit phải hoàn tất trong một interval hợp lệ; không tự chia qua giờ nghỉ trưa. Parser không hiểu phải giữ trạng thái tương ứng. Hours unknown không phải 24/7.

### 6.3. Kiểm khả thi

Mỗi insertion tính arrival, thời gian chờ, start/end và khả năng tới anchor tiếp theo. Di chuyển/move một điểm phải propagate lại phần sequence bị ảnh hưởng, không chỉ kiểm chính điểm đó.

Tách các chiều kết quả:

- `COMPLETE/PARTIAL`: bao nhiêu requested occurrences đã được xếp/giữ trong phương án.
- `FEASIBLE/INFEASIBLE/INDETERMINATE`: mức xác nhận constraint trong scope được kiểm.
- `scheduled_checked/scheduled_conditional/retained_fixed/unplaced`: counts không tính context ngoài requested thành coverage.

Unknown hours hoặc stale evidence được policy cho phép có thể tạo conditional proposal khi vẫn đủ số để tính; phải là INDETERMINATE cho constraint chưa kiểm. Route missing/ngoài policy không thành duration bằng 0. Duration policy là assumption có nhãn, không phải fact đã xác minh.

Available window là input, không tự đặt giờ mặc định cho một ngày. Thiếu start anchor thì nêu `START_ORIGIN_NOT_PROVIDED` và chỉ mô hình hóa từ điểm đầu. Thiếu end anchor không giả định về khách sạn. Anchor đã khai báo mà không đủ dữ liệu không được bỏ đi như thể chưa từng khai báo. Transfer buffer mặc định 0, mọi thay đổi buffer phải có source/config version và hash.

Nếu anchors cố định liên quan xung đột, ngày đó INFEASIBLE và không có apply group; các ngày độc lập vẫn có thể xử lý. Activity hiện hữu movable nhưng cuối cùng unplaced giữ interval cũ làm reservation. Candidate mới unplaced không tạo reservation giả. Đây là invariant của projection, không chỉ một dòng warning.

## 7. Thuật toán FR-DS02

### 7.1. Pipeline tìm lời giải

1. Replay current order và ghi kết quả đánh giá làm đối chứng nếu input cho phép đối chứng.
2. Tạo nearest-feasible baseline: xét các candidate còn lại, chọn travel nhỏ nhất trong tập được policy nhận, tie-break slack/closing rồi stable ID.
3. Chạy regret-2 feasible insertion trên các gaps giữa anchors. Candidate chỉ có một insertion khả thi được ưu tiên; các trường hợp còn lại dùng regret giữa hai insertion tốt nhất theo added travel, sau đó slack/stable ID.
4. Cải thiện bằng relocate/swap; mọi move qua evaluator và dependency/reservation checks.
5. Giữ incumbent hợp lệ. Chỉ thay nếu tốt hơn theo lexicographic objective.
6. Trả order, estimated times, constraint traces, unplaced và stop reason; không phát hành candidate đang đánh giá dở.

Objective: hard constraints/scope/fixed → số requested visits được xếp → travel → waiting/xáo trộn → stable tie-break. Regret là cách chọn bước, không thay objective. So sánh có cùng data policy và ghi riêng checked/conditional visits.

Không dùng weighted sum để đổi một visit lấy vài phút ngắn hơn. Không dùng LLM tạo thứ tự/lý do. Không thêm một solver service hoặc đổi sang mô hình học máy để thay việc implement. Không tuyên bố tối ưu toàn cục hoặc vô nghiệm chỉ vì budget kết thúc.

### 7.2. Ngân sách và khả năng hủy

Giữ các giá trị từ master/G1 config:

| Thành phần | Giới hạn ban đầu |
|---|---:|
| Requested occurrences/ngày | 50 |
| Requested occurrences/request | 100 |
| Routing nodes/ngày gồm context/anchors | 100 |
| Tổng routing nodes/request | 200 |
| Tổng inspected occurrences/request | 500 |
| Route acquisition tổng | 4.000 ms |
| Search | 750 ms hoặc 20.000 evaluations, ngưỡng đến trước |
| Gateway→Trip / Trip→Travel | 9.000 / 8.000 ms, chịu remaining deadline |
| Worker pool / queue / queue wait | 1 worker / 16 / 250 ms |

Giới hạn được tính trước khi loại candidate thiếu dữ liệu. Vượt cap trả lỗi có actual/limits/split_by. Không truncate hoặc chia scope tự động làm mất dependencies.

Worker pool phải có cancellation, backpressure, timeout cleanup và không giữ tài nguyên sau abort. Không khởi tạo một worker không giới hạn cho mỗi request. Trip Plan CRUD không đi qua queue search. Hết budget sau khi có incumbent thì trả incumbent với stop reason; chưa có thì trả kết quả không applicable, có giải trình IDs.

Các con số này là cấu hình được chọn, chưa phải benchmark đã đo. Đo và ghi evidence ở giai đoạn 2 đủ phát hiện event-loop/transport lỗi; nghiệm thu tải đầy đủ ở G3. Không tự tăng cap/deadline để làm một test vượt qua.

## 8. Travel orchestration và evidence

Travel pin catalog/enrichment/graph/profile/policy revisions một lần cho request. Evidence resolver kế thừa G1 và không ghi ngược Plan. User overrides thắng đúng scope; legacy snapshot chưa phân biệt được provenance giữ giá trị cũ và nhãn `LEGACY_UNVERIFIED`.

Tách rõ các bước: validate trusted DTO → resolve facts/normalized windows → acquire matrix/legs có budget → gọi core trong worker → map result/evidence → return. Không crawler, DuckDB hoặc network call trong heuristic. Matrix directed/null từ adapter G1 không được chuyển thành symmetric/default-zero khi map DTO.

Trả provider metadata compact bằng evidence references; không lặp cùng nguồn trên mọi ô matrix. `fetched_at`, stale/mock, profile estimate và graph build phải theo dữ liệu thật. Tắt `fallback_speed` cho matrix DSS. Snap vượt policy phải có reason, không đổi pin tùy ý để ép có route.

Bổ sung handler/RPC mới và đăng ký module thực sự. Handler Travel chỉ chấp nhận caller Trip theo cơ chế service-secret hiện có. Thiếu cấu hình/provider là degraded capability, không trở thành lý do làm toàn Trip/Gateway mất readiness.

## 9. Trip preview và Apply

### 9.1. Preview

Trip kiểm Member/access và expected version, lấy snapshot nhất quán trong transaction đọc ngắn. Không giữ transaction trong lúc gọi Travel. Sau khi nhận result, validate toàn bộ typed proposal: IDs, operation types, scope, counts, dependency groups, evidence/hash và dữ liệu bắt buộc. Malformed proposal bị reject toàn bộ; không dùng `storedItems()` cũ vì hàm đó cắt còn 50 items và bỏ row lỗi.

Recheck current access/version trước lưu proposal; Plan đổi thì conflict. Proposal TTL 30 phút. Input hash từ canonical decision inputs, evidence hash từ revisions/values dùng trong quyết định; timestamp sinh request không được làm cùng input có hash khác vô cớ.

Preview/Ignore không ghi Plan, không tăng plan_version và không phát PlanUpdated. Không nhận client-supplied proposal/matrix làm căn cứ Apply. UI/client payload được bàn giao dưới dạng schema và ví dụ; không tuyên bố đã sửa frontend.

### 9.2. Projection và nhóm phụ thuộc

Mặc định một nhóm theo ngày. Shared occurrence/reservation/constraint xuyên ngày phải được phát hiện và gộp trước preview. Người dùng chỉ chọn nguyên nhóm; không tự thêm operation hoặc nhóm chưa chọn.

Lưu logical order và semantic operations theo nhóm, không lưu raw global-position patches giả định mọi ngày đều được chọn. Khi Apply chọn subset, compose đúng subset trên pinned base rồi canonicalize positions. Đánh lại số position không được đổi relative order hoặc content của context không được phép thay đổi.

- `ORDER_ONLY`: không đổi/xóa starts_at, ends_at hoặc scheduled_date của activity hiện hữu. CREATE chỉ khi đã có explicit operation được chọn; activity mới untimed, có scheduled_date/duration rõ.
- `ORDER_AND_TIME`: chỉ ghi time patches đã preview; fixed context giữ nguyên; timed selection chỉ đổi nếu input đã cho phép.

Dựng exact resulting Plan gồm cả unchanged/unplaced/boundary context. Lưu `proposal_assessment` và `resulting_plan_assessment` riêng. Không lấy lịch mô phỏng để gắn FEASIBLE cho Plan thực vẫn giữ giờ cũ. ORDER_AND_TIME tạo known hard violation trong scope phải repair hoặc không phát hành group tương ứng.

Trước transaction ghi, dựng projection của selected groups bằng snapshot/evidence đã lưu, không provider/re-solve. Ảnh hưởng chưa được preview trả yêu cầu preview mới; không tự sửa proposal. Trong transaction kiểm version/hash/quyền một lần nữa.

### 9.3. Transaction, replay và lifecycle

Giữ thứ tự khóa thống nhất với các Plan writes hiện có, gồm trips guard, membership/receipt và operation uniqueness. Kiểm current Editor trước replay. Cùng key/fingerprint đã thành công trả outcome cũ trước khi áp quy tắc version/TTL của một Apply mới. Cùng key khác fingerprint trả conflict.

Apply mới commit cùng transaction: mutations → plan version tăng đúng một lần → audit → outbox → receipt/outcome. Bất kỳ lỗi nào rollback toàn bộ. Không dùng process-memory lock làm bảo vệ idempotency chính.

Thành công tiêu thụ proposal thành APPLIED kể cả chỉ chọn một phần day groups. Nhóm chưa chọn muốn Apply sau phải preview mới. `NO_CHANGE` vẫn APPLIED và có receipt nhưng giữ Plan version, không phát PlanUpdated hoặc mutation audit giả. Retry không lặp creation/event/audit mutation.

Giữ outcome idempotency tối thiểu 30 ngày hoặc policy hiện hữu dài hơn. Preview TTL và receipt retention là hai mốc khác nhau. Cleanup không phục hồi APPLIED thành PREVIEWED. Request cũ sau cleanup không được tái dựng từ payload client.

## 10. FR-DS04, draft và pagination

### 10.1. Temporal checker

Kiểm overlap theo `A.start < B.end && B.start < A.end`, với khoảng `[start,end)`. Kiểm mọi cặp giao nhau, kể cả interval lồng nhau và qua ranh giới ngày. Các thời điểm sai cấu trúc hoặc end≤start phải được validate theo contract; các interval hợp lệ nhưng overlap là advisory.

Không đặt constraint DB cấm overlap và không tự dời activity. Khi Travel lỗi, Trip chạy cùng temporal checker từ core; không sao chép một logic khác. Kết quả vẫn liệt kê travel chưa kiểm.

### 10.2. Travel và draft

Lấy mode từ request rõ hoặc Plan facts có nguồn. Thiếu mode trả `TRAVEL_MODE_NOT_PROVIDED`, không tự default DRIVING cho DS04. Giữ default GetRoute cũ riêng.

Adjacency theo ý định thực hiện trong snapshot. Positions mâu thuẫn times trả ORDER_TIME_MISMATCH và unchecked ở các chặng mơ hồ; vẫn kiểm overlap. Không sort ngầm theo timestamp, nhảy qua activity untimed/unlocated hoặc nối chặng qua đêm khi input không có continuity.

Gap 10 phút và travel 45 phút phải báo thiếu 35 phút. Thiếu route không kết luận lịch khả thi. Lấy đúng các legs cần kiểm, không dựng all-pairs matrix 500 activities. Route budget hết trả danh sách unchecked cụ thể; temporal scan vẫn hoàn tất.

Draft overlay dùng base/expected Plan version, validated proposed_changes và candidate hash. Nó không ghi Plan. Đổi draft/version phải kiểm lại. Save vẫn dùng quyền/version/structural validation hiện có, không bắt một validation receipt mới làm điều kiện ghi advisory.

### 10.3. Snapshot phân trang

DS04 cap 500 activities gồm boundary context; vượt cap trả 422. Page mặc định 200 warnings, tối đa 500. Temporal scan/tổng counts tính hết scope trước paging.

Trip lưu snapshot nhẹ TTL 10 phút: normalized inputs, pinned leg evidence, counters, result hash. Cursor opaque gắn validation ID, Plan/candidate/evidence/result hashes và offset; trang sau recheck quyền/current version rồi đọc cùng snapshot. Không fetch provider mới cho một trang tiếp theo. Draft/version đổi hoặc snapshot hết hạn thì yêu cầu kiểm lại.

500 intervals cùng overlap có thể tạo 124.750 cặp. Không render/store/truyền toàn bộ verbose warnings qua gRPC chỉ để Gateway lấy 200 dòng. Dùng input/evidence compact và generation xác định cho trang; IDs và tổng counts ổn định giữa các trang.

## 11. Gateway, wire compatibility và lỗi

REST/RPC đích:

| REST | RPC Trip → Travel |
|---|---|
| `POST /api/v1/trips/{trip_id}/recommendations/route-order` | `PreviewRouteOrder` → `RecommendRouteOrder` |
| `POST /api/v1/trips/{trip_id}/schedule-validation` | `ValidateSchedule` → `ValidateSchedule` |
| Endpoint Apply/Ignore recommendation hiện có | Typed ROUTE_ORDER branch trong cùng ownership Trip |

Giữ `ALL = PACKING + DRESS_CODE`. Không đổi endpoint preview cũ để tự gọi route-order. Giữ legacy response/status đã có; status endpoint mới theo contract G1/master, không suy từ việc copy handler cũ.

Tại baseline, `recommendation-proxy.ts` chưa match URL nested route-order. Agent phải sửa route dispatch/matches thật và có test request qua Gateway, không chỉ gọi service method. Apply hiện dùng body `item_ids`, `expected_plan_version`; `apply_request_id` đi từ `Idempotency-Key`. Reuse tên wire đã chốt ở G1, không tự thêm một API cạnh tranh chỉ vì domain gọi là selected groups. Nếu G1 giữ IDs nhóm tương thích regex item ID hiện có thì vẫn phải kiểm branch cap/validation đúng cho ROUTE_ORDER; không áp MAX_ITEMS của packing lên số operations/occurrences.

Bổ sung RPC catalog deadline, mapping HTTP/gRPC và transport limits theo payload có cap. Chỉ thêm RPC vào proto chưa chứng minh handler được register hoặc Gateway gọi đúng. Bắt buộc request-level integration.

Bảng lỗi tối thiểu theo master: 400 validation/partial dependency group; 403 current Editor; 404 access/resource; 409 version/state/idempotency; 422 unsupported scope/cap; 429 queue overload với Retry-After; 503 DS02 Travel unavailable. DS04 degraded thành công phải có unchecked reason. Proposal malformed từ Travel không được biến thành một response FEASIBLE rỗng.

## 12. Bộ kiểm thử bắt buộc và oracle

Verifier đọc contract và fixture, không gọi production evaluator để kết luận engine đúng. Có thể dùng chung types/fixture format; không dùng chung phần kiểm ràng buộc. Enumerator TypeScript cho ca nhỏ tối đa 8 lượt ghé là công cụ đối chiếu những trường hợp biết đáp án, không biến toàn release thành nghiên cứu tối ưu toàn cục.

| ID | Ca tối thiểu | Kết quả bắt buộc |
|---|---|---|
| E2-01 | Mở/đóng nhiều ca, waiting, duration vừa/không vừa | Không xếp xuyên giờ nghỉ hoặc sau đóng; reason đúng |
| E2-02 | Last-admission khác closing | Kiểm admission riêng, không chỉ end trước closing |
| E2-03 | Host UTC và Việt Nam; Trip/venue timezone khác | Output instants/constraint result tương đương |
| E2-04 | Fixed anchors trước/sau window, fixed conflict | Không dời anchor; group ngày lỗi không applicable |
| E2-05 | Current order không khả thi, tồn tại reorder đủ điểm | Positive fixture xếp được lịch và verifier nhận |
| E2-06 | Directed routes, null route, route 0 hợp lệ | Không symmetric hóa/null→0; không gộp occurrence |
| E2-07 | Unknown hours, policy duration, no-duration category | Conditional có nhãn hoặc unplaced đúng nguyên nhân |
| E2-08 | Stale còn hạn/quá hạn, graph/profile khác | Không dùng cache sai semantics; conditional đúng |
| E2-09 | 2 visits cùng POI; duplicate activity ID | Giữ intentional repeat; reject duplicate reference |
| E2-10 | Candidate ngoài scope/missing coords/admin unknown | 100% accountability, không silent filter |
| E2-11 | Unselected untimed context và movable rồi unplaced | Giữ barrier/reservation; resulting Plan không mất activity |
| E2-12 | Start/end anchor thiếu hoặc đã khai báo nhưng không đủ dữ liệu | Scope/unchecked đúng, không giả origin/hotel |
| E2-13 | Cutoff/cancel/queue overflow, at cap và over cap | Incumbent hợp lệ hoặc not-applicable; 429/422 đúng |
| E2-14 | Chọn ngày 1 có CREATE, chỉ ngày 2, cả hai | Chỉ semantic operations đã chọn; position mapping đúng |
| E2-15 | Cross-midnight dependencies và chọn nửa group | Group đóng phụ thuộc hoặc request bị reject; không auto thêm |
| E2-16 | ORDER_ONLY đối chiếu trước/sau | Existing time/date giữ nguyên; simulation tách Plan thực |
| E2-17 | ORDER_AND_TIME có subset và unplaced activity cũ | Reservation cũ được tôn trọng, không phát group sai |
| E2-18 | Member preview, Editor bị thu hồi trước Apply/replay | Preview hợp lệ; quyền ghi kiểm theo trạng thái hiện tại |
| E2-19 | v10 preview, Plan thành v11; TTL đúng biên | Conflict; không ghi Plan |
| E2-20 | Hai Apply đồng thời cùng key; mất response rồi retry | Một outcome/mutation, không thêm activity/event |
| E2-21 | Cùng key khác fingerprint; hai keys cùng proposal | Conflict đúng; không có lần Apply thứ hai |
| E2-22 | Lỗi sau một mutation nhưng trước receipt/outbox commit | Transaction rollback toàn bộ |
| E2-23 | NO_CHANGE và retry; phần group chưa chọn | APPLIED/receipt, version giữ nguyên, không PlanUpdated |
| E2-24 | Cleanup/retention sau TTL và outcome đã Apply | Replay đúng trong retention; hết retention không tái dựng |
| E2-25 | Touching, nested overlaps, cross-date intervals | Đúng mọi cặp; touching không overlap |
| E2-26 | A14–15, B15:10–16, route45 | Thiếu35; không tự dời lịch |
| E2-27 | Mode thiếu, order/time mismatch, missing leg | Temporal vẫn đủ; chặng mơ hồ unchecked |
| E2-28 | Travel unavailable, provider unavailable, Plan save có conflict | DS04 temporal vẫn chạy; Plan CRUD/advisory save hoạt động |
| E2-29 | 500 overlap activities, nhiều trang, source refresh giữa trang | Total counts đầy đủ, paging pinned, payload hữu hạn |
| E2-30 | Cursor hết TTL/Plan đổi/draft đổi/quyền mất | Không dùng trang cũ như kết quả hiện tại |
| E2-31 | Packing/dress code ALL và manual reorder cũ | Hành vi cũ giữ đúng contract, không gọi DSS ngoài ý định |
| E2-32 | Typed proposal malformed hoặc thiếu field qua service boundary | Reject toàn bộ; không truncate để đạt PASS |

Property tests tập trung vào invariant: không mất/nhân đôi IDs, fixed bất biến, context relative order giữ nguyên, checked schedule hợp lệ theo independent checker, bounds đúng, retry idempotent. Lưu seed và counterexample đã thu nhỏ khi có lỗi. Không tạo một test chỉ kiểm đúng giá trị mà production implementation tự trả lại.

## 13. Commands và evidence

### 13.1. Lệnh đã có tại baseline

Chạy từ root repo, sau khi đọc package scripts và kiểm môi trường. Không tự upgrade Node/pnpm/dependencies để xử lý một lỗi cấu hình.

```bash
corepack pnpm build
corepack pnpm contracts:lint
corepack pnpm contracts:check
corepack pnpm contracts:test
corepack pnpm contracts:rest
corepack pnpm test
corepack pnpm lint
corepack pnpm trip:test
```

Nếu thay proto, chạy `corepack pnpm contracts:generate` trước `contracts:check`. Chỉ chạy gate compatibility theo runner hiện có và base ref thực đã fetch; không dùng một ref tưởng tượng. `trip:test` là runner integration có setup thật; `scripts/plan-integration.mjs` và `scripts/order-times-integration.mjs` là scenario modules được import, không chạy chúng trực tiếp rồi báo PASS vì process exit 0.

Các tests targeted chạy qua Vitest với path thực đã tạo. Sau khi merge các workers, chạy bộ G2 thống nhất trên một commit/worktree; không cộng các PASS từ nhiều code states khác nhau thành một kết quả cuối.

### 13.2. Lệnh phải tạo hoặc hoàn thiện trong giai đoạn này

Các command sau là **deliverables mới**, chỉ được dùng sau khi được thêm vào package scripts và có implementation chạy thật:

| Command mục tiêu | Hành vi cần có |
|---|---|
| `corepack pnpm dss:test` | Core/domain/property fixtures và independent checker; fail exit code thật |
| `corepack pnpm dss:integration:test` | DB cách ly, services/contracts thật, concurrency/Apply/DS04 fallback/cursor scenarios |

Nếu G1 đã tạo command tương đương, giữ một tên canonical đã ghi trong REPO_MAP/DECISIONS thay vì tạo hai runner khác nghĩa. CI phải chạy runner mới ở môi trường phù hợp. Không thay unit check Linux/Windows bằng một job chỉ có trên máy agent.

Mỗi run ghi: task/gate ID, tested code SHA và dirty diff hash nếu có, command/flags, môi trường đã redacted, input fixture/data revisions, bắt đầu/kết thúc, exit code, summary assertions, artifact paths/hash và limitations. `NOT_RUN` không là PASS. Integration thất bại vì Docker/DB/credential là blocker môi trường có bằng chứng, không được thay bằng mock rồi nhận G2.

## 14. Khôi phục phiên và điểm checkpoint của giai đoạn 2

Theo RESUME_PROTOCOL, integrator cập nhật state sau mỗi task có evidence, trước một integration run dài, sau kết quả run và trước kết thúc phiên. Worker gửi báo cáo vào task riêng; không cùng ghi STATUS/HANDOFF.

Checkpoint của task engine phải có algorithm/policy versions, fixture seed, case đang lỗi, incumbent/search assumptions, files đang sửa, tests đã chạy và bước tiếp theo chính xác. Checkpoint của Apply phải có schema/contract revision, failing race sequence, trạng thái DB cách ly, receipt key/test trip IDs trong artifact nội bộ không nhạy cảm và cách chạy lại scenario.

Sau ngắt phiên:

1. Đọc state và task artifacts, kiểm git status/diff/log cùng worktree hiện tại.
2. Kiểm artifact/run thực tồn tại và fingerprint còn khớp dependencies.
3. Phát hiện job còn chạy bằng mechanism của môi trường trước khi khởi động lại. Không tái sử dụng session handle/PID chỉ từ một chat cũ mà chưa kiểm.
4. Chọn bước chưa hoàn thành nhỏ nhất. Chỉ chạy lại tests/gates bị thay đổi hoặc còn chưa có evidence hợp lệ.
5. Nếu test đã PASS trước một sửa code liên quan, đánh evidence cũ là stale và chạy lại phần liên quan. Không reset code về baseline vì status ghi cũ.
6. Nếu state và reality không khớp, ghi reconciliation entry với bằng chứng; giữ mọi thay đổi chưa rõ ownership và xử lý theo AGENT_RULES.

Không xóa DB/test artifacts hoặc build lại dataset để “làm sạch” khi chưa xác định đó là môi trường cách ly và đúng task được phép reset.

## 15. Gate G2 và bàn giao

Phase P2 chỉ được đặt READY_FOR_REVIEW khi G2 PASS và các điều kiện dưới đây đạt; ACCEPTED do chủ dự án quyết định và được ghi theo APPROVALS:

- P2-01..P2-12 có kết quả và evidence; mọi invariant quan trọng ở E2 có kiểm chứng phù hợp.
- Dedicated API/RPC đã hoạt động qua Gateway, không chỉ compile.
- Independent checker và positive fixtures chứng minh engine tạo được phương án hữu ích, không toàn unplaced.
- Snapshot/evidence không mất qua các service; legacy overrides và six-region scope được giữ.
- Apply/NO_CHANGE/concurrency/rollback thực sự chạy trên PostgreSQL cách ly.
- DS04 draft/pagination/temporal fallback đúng và Plan CRUD không bị provider outage chặn.
- Contracts/generated/runtime inventory/error mappings đồng bộ; packing/dress/manual reorder regressions đạt.
- Budget/cancellation/overload behavior có kiểm thử; các thông số chưa benchmark đầy đủ được bàn giao rõ cho G3.
- Không claim đã hoàn thành frontend, activate production hoặc deploy khi mới có backend artifacts.

Gói G2 gồm commit/diff, contract/schema/policy versions, command index, report theo E2, known limitations, failures đã sửa, remaining release work và checkpoint trạng thái. Dùng [PHASE_REVIEW template](../templates/PHASE_REVIEW.md); cập nhật EVIDENCE_INDEX, TASK_BOARD, STATUS và HANDOFF theo quy ước chung.

Bàn giao cho G3 các fixture IDs, canonical POI IDs, region/data/graph revisions và test-input manifests để chạy real-data acceptance. Mỗi địa bàn cần một đề xuất không rỗng sử dụng ít nhất hai routing nodes và ít nhất một route leg thật trong kết quả; hours thiếu vẫn được conditional. Nếu chưa chạy coverage này ở G2 thì ghi rõ NOT_RUN để G3 thực hiện, không nhận là đã nghiệm thu sáu vùng.

Giai đoạn 3 nhận một backend tích hợp và dataset/evidence baseline có thể chạy; không nhận một bài thiết kế chưa có handler hoặc một bộ test chỉ dùng mock nhưng đã được ghi là runtime PASS.

## 16. Cách dùng Codex Astra 6.2 và effort

Default của giai đoạn 2 là **Codex Astra 6.2, effort high**. Dùng xhigh có mục tiêu khi gặp một vấn đề cần suy luận sâu: dependency closure qua nhiều ngày, reservation/projection không nhất quán, transaction race khó tái hiện, invariant sai trong counterexample hoặc performance cutoff gây hành vi không ổn định.

Trước khi chuyển effort, agent chuẩn bị case tối thiểu, kết quả mong đợi, actual result và phần thiết kế đang mâu thuẫn; lưu checkpoint. Không đổi effort để che thiếu dữ liệu, credential hoặc bỏ bước kiểm thử. Nếu agent không thể đổi model/config của phiên, ghi đề nghị cụ thể vào HANDOFF để người dùng mở phiên xhigh; phần việc độc lập còn làm được vẫn tiếp tục.

Không cần xhigh cho copy/mapping DTO, viết tài liệu, cập nhật generated contracts, chạy test hoặc routine fixes đã có lỗi rõ. Người dùng không phải tự giải thuật toán; agents phải chuẩn bị và xử lý công việc kỹ thuật tới một kết quả duyệt được.
