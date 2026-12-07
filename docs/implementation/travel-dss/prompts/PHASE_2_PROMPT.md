# Prompt giao việc — Giai đoạn 2: engine DSS và tích hợp backend

P2 dùng nhánh chung `integration/travel-dss-p2-p3`, với mục tiêu 5–7 commit theo milestone. Khi được phép merge vào main, giữ lịch sử milestone bằng merge commit theo [Git Workflow](../GIT_WORKFLOW.md).

Bạn đang triển khai giai đoạn 2 của Wolfari Travel Intelligence & DSS, trọng tâm FR-DS02 và FR-DS04, trong repository Wolfari-backend đang mở. Tôi đã chấp thuận chiến lược tổng thể. Hãy thực hiện công việc đến kết quả có thể kiểm chứng và duyệt; không chỉ trả một kế hoạch hoặc một bản demo thuật toán.

Tôi dự kiến dùng Codex Astra 6.2 effort high cho phiên này. Dùng quy tắc escalation trong tài liệu để đề nghị xhigh cho một vấn đề cụ thể khi cần; không coi việc đổi model/effort là điều kiện bắt đầu. Agents thực hiện công việc kỹ thuật, tôi duyệt gói kết quả. Không yêu cầu tôi nhập liệu, sửa code, tự chạy tests hoặc xác minh từng POI.

## 1. Đọc context và khôi phục trạng thái trước khi sửa

Đầu tiên xác nhận repo root, branch/worktree, HEAD, git status và các instructions áp dụng. Đọc theo thứ tự:

1. `AGENTS.md` ở root và instructions gần các file sẽ sửa.
2. `docs/implementation/travel-dss/README.md`.
3. `docs/implementation/travel-dss/AGENT_RULES.md` và `RESUME_PROTOCOL.md`.
4. `docs/implementation/travel-dss/state/STATUS.md`, `HANDOFF.md`, `TASK_BOARD.md`.
5. `state/DECISIONS.md`, `APPROVALS.md`, `EVIDENCE_INDEX.md` và report G1/task đang nhận.
6. `MASTER_STRATEGY.md`, `PHASE_GATES.md`, `REPO_MAP.md`.
7. `phases/PHASE_2_ENGINE_AND_INTEGRATION.md`.
8. Các outputs thực của G1: `design/CONTRACT_FREEZE.md`, `design/DATA_MODEL.md`, `design/PROVIDER_CAPABILITIES.md`, các schema/contracts/fixtures/manifest mà evidence G1 chỉ tới.

Các đường dẫn rút gọn ở trên nằm dưới `docs/implementation/travel-dss/`. Nếu một file được liệt kê là output G1 chưa tồn tại, ghi đúng missing artifact và kiểm task tương ứng; không tự giả rằng nó đã hoàn thành.

Nếu đây là phiên tiếp tục sau ngắt, phải đọc trạng thái và đối chiếu với code/artifact thật trước. Không tạo bộ task mới, reset status, xóa worktree hoặc chạy lại full ingest chỉ vì bạn chưa nhớ phiên cũ. Không tin một chữ PASS nếu evidence thuộc SHA/input/schema khác. Đánh dấu evidence bị ảnh hưởng là stale và chỉ chạy lại phần cần thiết. Kiểm job thực còn chạy trước khi khởi động một bản sao; session handle/PID từ chat cũ không tự là bằng chứng job còn sống.

Ghi một reconciliation ngắn: task đang dở, code/evidence đã xác nhận, khác biệt so với checkpoint và hành động tiếp theo. Sau đó bắt đầu task còn thiếu nhỏ nhất có thể làm. Quyền/phê duyệt đã có trong phiên hoặc APPROVALS không cần hỏi lại.

## 2. Mục tiêu giai đoạn này

Hoàn thiện đường backend thật:

- `POST /api/v1/trips/{trip_id}/recommendations/route-order` qua Gateway → `Trip.PreviewRouteOrder` → `Travel.RecommendRouteOrder`.
- Engine pure TypeScript trong `@wolfari/dss-core`, orchestration trong Travel.
- Trip tạo/lưu proposal, kiểm quyền/version/TTL, Apply đúng các nhóm được chọn bằng transaction, chống lặp.
- `POST /api/v1/trips/{trip_id}/schedule-validation`, kiểm Plan/draft, pagination nhất quán, fallback kiểm thời gian khi Travel không sẵn sàng.
- Contract/generated/OpenAPI/runtime inventory, unit/property tests, verifier độc lập và PostgreSQL integration có kết quả thật.

Giai đoạn 1 đã chuẩn bị domain/contracts/schema, chuỗi evidence, region resolver, matrix adapter và full-scope candidate sáu vùng. Kiểm bằng chứng đó rồi kế thừa. Nếu phát hiện thiếu hoặc sai, tạo task sửa đúng phần bị ảnh hưởng, không tự quay lại xây lại toàn bộ G1. Việc thiếu hours của POI không chặn triển khai engine. Giai đoạn 3 sẽ nghiệm thu full real-data flow, tải, failure paths, operations và release; đừng dồn mọi integration test tới giai đoạn 3.

## 3. Các quyết định phải giữ nguyên

- Chỉ một hướng kiến trúc đã chốt: Travel tính; Trip sở hữu Plan/quyền/snapshot/Apply; core thuần không biết HTTP/DB/NestJS/generated proto.
- Catalog/enrichment mới trong sáu mã `48`, `46`, `01`, `79`, `22`, `31`; không pilot hoặc thu hẹp sản phẩm về một bộ POI mẫu. Catalog size khác request size.
- Không thêm microservice AI, Redis/Kafka/vector DB, solver service hoặc LLM lập lịch.
- `ALL` của recommendation cũ vẫn chỉ packing + dress code. GetRoute và manual reorder cũ giữ contract riêng.
- Mọi requested occurrence được giải trình đúng một lần. Intentional repeat cùng POI vẫn giữ riêng. Duplicate activity reference là lỗi; không dedupe theo tọa độ.
- Không bịa giờ mở cửa, route, nhiệt độ hoặc mức xác minh. Null không thành 24/7 hoặc 0 phút. Stale trong policy có nhãn conditional; ngoài policy là unavailable.
- Timed activity mặc định FIXED. Movable cần explicit permission trong preview; đổi giờ thật cần operation được chọn. Duration policy có version/source, không âm thầm thay duration của timed activity.
- Có tọa độ không có nghĩa đã xác minh entrance. Legacy snapshot không rõ override/provider giữ giá trị cũ; catalog refresh không tự sửa Plan.
- Preview/Ignore/validation không thay Plan. Provider outage không chặn đọc/sửa Plan.

## 4. Thực hiện theo task graph trong tài liệu giai đoạn 2

Bắt đầu P2-01 để xác nhận G1/HEAD/ownership, rồi thực hiện P2-02..P2-12 theo dependencies. Dùng agents song song khi có phạm vi độc lập. Integrator giữ shared contracts, migration numbering, package/lockfile và state chung; workers dùng worktree/owned paths riêng. Verification worker viết checker từ contract, không sao chép evaluator sản xuất.

Core phải có temporal checks, normalized-window evaluator PASS/FAIL/UNKNOWN, duration policy, reason traces và objective. DS02 chạy replay current order → nearest-feasible baseline → regret-2 insertion → relocate/swap có budget. Giữ incumbent hợp lệ, chỉ đổi khi tốt hơn theo objective: hard constraints → số requested visits xếp được → travel → waiting/xáo trộn → stable tie-break. Không dùng một weighted score để bỏ điểm cho tuyến ngắn hơn. Không gọi network trong search.

Kiểm cả thời gian đến anchor sau, available windows, nhiều ca/qua nửa đêm/last-admission. User chưa khai start/end anchor phải được mô tả scope rõ; anchor đã khai mà thiếu dữ liệu không được bỏ đi. Unselected untimed context giữ barrier/uncertainty. Activity hiện hữu movable nhưng cuối cùng unplaced vẫn giữ interval cũ làm reservation; không xếp một activity khác lên khoảng đó bằng cách bỏ activity unplaced khỏi timeline.

Giữ limits/deadlines đã chốt trong master/G1. Requested count trước lọc missing; distinct route nodes khác occurrences; total inspected context cũng có cap. Vượt cap trả 422 rõ, không truncate. Worker pool bounded, có cancellation/queue timeout, không chặn event loop hoặc Plan CRUD. Hết budget trả incumbent đã kiểm hoặc not-applicable có reasons, không trả kết quả dở dang.

## 5. Các điểm Apply phải kiểm thật kỹ

Trip lấy snapshot nhất quán và recheck access/version trước lưu proposal; không giữ DB transaction trong lúc gọi Travel. Validate typed proposal toàn bộ, không dùng hàm `storedItems()` cũ để cắt items hoặc bỏ row lỗi. TTL proposal 30 phút; hashes phản ánh decision input/evidence, không tin payload proposal của client.

Nhóm Apply mặc định theo ngày, nhưng dependencies xuyên ngày hoặc shared reservations phải được phát hiện/gộp trước preview. User chọn nguyên nhóm; không tự thêm nhóm chưa chọn. Lưu logical order/semantic operations; compose đúng subset rồi canonicalize global positions, không dùng raw positions đã tính giả định Apply tất cả ngày.

Tách `proposal_assessment` và `resulting_plan_assessment`. ORDER_ONLY giữ nguyên time/date của activity hiện hữu; giờ mô phỏng không trở thành giờ đã lưu. ORDER_AND_TIME chỉ lưu patches đã preview và được chọn. CREATE_ACTIVITY chỉ có explicit create intent và operation tương ứng. Group tạo known hard violation trong scope phải repair hoặc không phát hành như phương án khả thi.

Trước ghi, kiểm projection bằng evidence đã lưu; trong transaction recheck permission/version/hash/receipt. Kế thừa khóa Trip/membership/receipt và bảo vệ idempotency ở DB. Same key/fingerprint đã thành công trả outcome cũ sau kiểm quyền hiện tại, trước kiểm version/TTL của Apply mới. Khác fingerprint là conflict.

Mutations, version, audit, outbox và receipt phải nguyên tử. NO_CHANGE vẫn tiêu thụ proposal thành APPLIED nhưng không tăng version hoặc tạo PlanUpdated/mutation audit giả. Proposal đã Apply một subset không dùng lại để Apply nhóm còn lại. Không provider fetch/re-solve trong transaction. Receipt retention khác preview TTL và cleanup không được làm request cũ tạo thêm dữ liệu.

Giữ wire Apply theo CONTRACT_FREEZE: baseline dùng `item_ids`, `expected_plan_version` và `Idempotency-Key` header. Domain gọi là groups không cho phép tự đổi tên body hoặc mở thêm một đường ghi Plan khác.

## 6. FR-DS04 và degrade path

Overlap theo `[start,end)`; touching không overlap; kiểm mọi nested pair và boundary context cần thiết. A14–15, B15:10–16, route45 phải báo thiếu35 phút. Không tự dời lịch và không đặt DB constraint cấm overlap.

Mode phải rõ từ request hoặc Plan fact đáng tin. Thiếu mode/route trả unchecked reason. Positions mâu thuẫn times thì warning/ambiguous adjacency, không sort ngầm hoặc bỏ qua activity không có giờ/tọa độ. Chỉ lấy các legs cần kiểm, không ma trận all-pairs 500 activities.

Draft overlay không ghi Plan. Cap DS04 500, page mặc định200/max500, complete counts trước paging. Validation snapshot TTL10 phút phải pin inputs/evidence/result hash; trang sau recheck access/version và dùng cùng snapshot. Không fetch provider mới giữa các trang. Kiểm worst-case 500 intervals cùng overlap mà không truyền 124.750 verbose warnings qua gRPC.

Travel unavailable thì Trip chạy temporal checker chung từ core và trả travel unchecked. Plan save có thời gian đúng cấu trúc vẫn hoạt động với advisory; không tạo một validation receipt bắt buộc mới để được Save.

## 7. Kiểm chứng và trạng thái

Dùng bộ E2-01..E2-32 trong file giai đoạn, đặc biệt: positive reorder, missing/stale data, timezone, reservations, partial groups/global positions, cross-day dependencies, member permissions, version race, TTL boundary, concurrent Apply, lost-response retry, rollback, NO_CHANGE và DS04 fallback/pagination.

Verifier độc lập không import production evaluator. Enumerator nhỏ tối đa8 visits chỉ dùng cho những fixture kiểm được; không biến việc triển khai thành bài nghiên cứu. Property failure phải lưu seed/counterexample tái hiện được.

Commands đã có cần kiểm theo package.json: build, contracts:lint/check/test/rest, test, lint và trip:test. Thay proto thì regenerate bằng runner chính thức. `scripts/plan-integration.mjs` và `order-times-integration.mjs` là scenario modules, không chạy trực tiếp rồi báo PASS. `dss:test` và `dss:integration:test` là deliverables phải tạo nếu G1 chưa có runner canonical tương đương; không gọi một script chưa tồn tại như bằng chứng đã chạy.

Mỗi evidence có tested SHA/diff hash, command, input/config/schema/graph versions, môi trường đã redacted, exit code, assertions và artifact paths/hash. Không gộp PASS của các workers ở nhiều code states thành PASS cho commit tích hợp. Chưa chạy phải ghi NOT_RUN; DB/Docker/credential bị chặn phải ghi blocker thật, không thay bằng mock để nhận G2.

## 8. Cách kết thúc hoặc tiếp tục phiên

Không kết thúc ngay sau code đầu tiên hoặc sau một happy path. Hoàn thành các task và gate trong scope đang được giao; tự sửa các lỗi thuộc phạm vi. Nếu bị chặn một phần, tiếp tục việc độc lập có thể làm và chuẩn bị gói blocker cụ thể.

Sau mỗi task có evidence, trước/sau run dài và trước ngắt phiên, integrator cập nhật TASK_BOARD, EVIDENCE_INDEX, STATUS, HANDOFF và RUN_LOG theo quy ước. Ghi task đang dở, files/worktree, last successful evidence, failing case, jobs/checkpoints và hành động tiếp theo chính xác. Không ghi secret vào Markdown hoặc raw logs được commit.

Kết thúc G2 bằng gói READY_FOR_REVIEW khi đủ evidence; không tự ghi ACCEPTED thay chủ dự án. Gói cuối phải nêu: implementation đã tích hợp, commands thực chạy/kết quả, contract/schema/policy versions, known limitations, mọi NOT_RUN/BLOCKED còn lại và những việc G3 tiếp nhận. Không báo UI/production đã hoàn thành nếu mới có backend artifacts.

Không tự push/merge/activate production/deploy nếu phiên chưa có ủy quyền tương ứng. Mọi chuẩn bị code, test, migration/runbook và gói duyệt phải làm trước. Hãy bắt đầu bằng việc đọc context, reconcile trạng thái thực, rồi thực hiện task P2 chưa hoàn thành đầu tiên có dependencies đã sẵn sàng.

## Quy tắc evidence và checkpoint áp dụng cho phiên này

Giữ writer ownership/expected-parent guard; STATUS ghi cuối sau checkpoint. Test/gate run pin code/config/build artifacts, ghi fingerprint đầu/cuối; không nhận PASS nếu source/dist đổi giữa run. Kiểm revalidation_required và dependency_ready của inputs hiện tại, không chỉ nhìn approval lịch sử. Ghi LOCAL_ONLY hoặc REMOTE_VERIFIED theo độ bền thực; local commit không chứng minh đã sao lưu sang nơi khác. Thực hiện các quy tắc này theo RESUME_PROTOCOL, không tự reset state hoặc tạo quyền push/upload chưa được cấp.
