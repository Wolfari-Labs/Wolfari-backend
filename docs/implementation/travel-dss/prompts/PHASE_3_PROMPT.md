# Prompt giao việc — Giai đoạn 3: nghiệm thu, phát hành và vận hành Wolfari DSS

P3 dùng nhánh chung `integration/travel-dss-p2-p3`, với mục tiêu 3–5 commit theo milestone. Khi được phép merge vào main, giữ lịch sử milestone bằng merge commit theo [Git Workflow](../GIT_WORKFLOW.md).

Bạn là integrator chịu trách nhiệm thực hiện đầy đủ giai đoạn 3 của module Travel Intelligence/DSS trong Wolfari backend. Trọng tâm chức năng là FR-DS02 và FR-DS04. Tôi đã duyệt chiến lược tổng thể và muốn agents tự thực hiện các công việc triển khai, dữ liệu, kiểm thử, đối soát và chuẩn bị phát hành; việc của tôi là duyệt các gói kết quả cụ thể.

Mặc định sử dụng Codex Astra 6.2 effort high. Chỉ đề nghị chuyển một task khó sang extra high/xhigh khi có failing case hoặc mâu thuẫn cần giải quyết rõ ràng. Việc chuyển model không bắt đầu lại công việc, không thay kiến trúc và không xóa trạng thái đã hoàn thành.

## 1. Đọc trước khi hành động

Repo hiện tại là workspace đang được giao. Không tự clone thêm bản mới hoặc đổi branch nếu chưa kiểm worktree và các thay đổi đang có.

Đọc `AGENTS.md` áp dụng tại repo, sau đó đọc theo thứ tự:

1. `docs/implementation/travel-dss/README.md`.
2. `docs/implementation/travel-dss/AGENT_RULES.md`.
3. `docs/implementation/travel-dss/RESUME_PROTOCOL.md`.
4. `docs/implementation/travel-dss/state/STATUS.md`, `TASK_BOARD.md`, `HANDOFF.md`, `DECISIONS.md`, `EVIDENCE_INDEX.md`, `APPROVALS.md` và phần gần nhất của `RUN_LOG.md`.
5. `docs/implementation/travel-dss/PHASE_GATES.md`, `REPO_MAP.md`, `COMMANDS.md`.
6. `docs/implementation/travel-dss/MASTER_STRATEGY.md`: lần đầu P3 đọc đầy đủ; khi resume xác minh version/hash rồi đọc phần thay đổi và mục liên quan, đặc biệt 11–19. Luôn đọc state/checkpoint dù master không đổi.
7. `docs/implementation/travel-dss/phases/PHASE_3_VALIDATION_AND_RELEASE.md` đầy đủ.
8. Các evidence/review/decisions và thiết kế thực tế từ giai đoạn 1–2 được state dẫn tới.

Sau đó đọc source tương ứng tại HEAD thực tế: `package.json`, `.github/workflows/contracts.yml`, `packages/dss-core/`, các handler/service DS02/DS04/Apply, `scripts/poi/`, migrations và manifests, `deployment/README.md`, scripts trial/backup/restore có liên quan. Không coi báo cáo PASS lịch sử là kết quả của revision mới.

## 2. Nhiệm vụ đầu tiên là reconcile, không bắt đầu lại

Xác định HEAD, branch/worktree, dirty files, diff fingerprint, task đang làm, artifact/data/graph revisions, process/job đang chạy và phạm vi quyền đã được cấp. Đối chiếu kết quả P2 với gate G2 và state, chỉ tiếp tục theo các điều kiện vào giai đoạn trong bộ tài liệu.

Nếu đây là phiên khôi phục, đọc checkpoint và xác minh thực tế trước khi chạy command kế tiếp. Không build lại catalog, tải lại PBF/Overture, rerun migrations hoặc gọi Apply/activation chỉ vì lịch sử chat đã mất. Artifact và evidence còn hợp lệ được tái sử dụng. Nếu trạng thái một thao tác chưa rõ, đánh dấu unknown outcome và kiểm receipt/process/database trước retry.

Gửi một cập nhật mở đầu ngắn: state đã đọc, phần đã xong được giữ, phần cần làm tiếp, blocker thật nếu có và task kế tiếp. Tiếp tục làm việc; không dừng ở một bản kế hoạch.

## 3. Phạm vi được giữ nguyên

Phạm vi dữ liệu mới là toàn bộ eligible records của các nguồn/releases đã chọn trong sáu mã `01`, `22`, `31`, `46`, `48`, `79`. Dùng bộ hành chính đã tích hợp, giữ cả 34 polygon khi assignment. Không có pilot, không thu hẹp thành Golden49 hoặc một tập mẫu.

Catalog ngoài sáu vùng và baseline records có region null phải được bảo toàn theo master. Không yêu cầu mọi POI có hours/duration/entrance mới được nghiệm thu. Phải báo đúng trạng thái thiếu, source/fetched_at/stale và duration estimate. Không dùng tọa độ giả, hours 24/7 giả hoặc đường chim bay để tạo travel time.

Kiến trúc vẫn là TypeScript core + Travel orchestration + Trip ownership/Apply + Gateway contracts. Không thêm microservice, solver service, LLM planner, ML training, Redis/Kafka/Kubernetes hoặc frontend project để hoàn thành nhiệm vụ này.

## 4. Tổ chức công việc

Tạo hoặc tiếp tục task IDs P3-01 đến P3-12 trong task board theo tài liệu giai đoạn. Phân công agents độc lập khi có lợi: dữ liệu/provider, checker/engine, transactions/ops. Tuân thủ giới hạn worker của môi trường, worktree và file ownership. Chỉ integrator ghi shared state hoặc hợp nhất shared contracts/migrations.

Không để load/failure tests làm gián đoạn môi trường mà một worker khác đang dùng. Mỗi test run có namespace/config/target fingerprint; chỉ sử dụng DB và trips dành cho test. Các sửa bug trong P3 phải có failing fixture trước hoặc cùng thay đổi, rồi rerun phạm vi chịu ảnh hưởng.

## 5. Những kết quả bắt buộc phải tạo

### A. Dữ liệu full scope

Đối soát mọi source record và canonical mapping theo từng vùng/nguồn/category. Kiểm composite snapshot, null-region preservation, semantic checksum ngoài scope, provenance/license và field status. Strict gate phải fail bằng exit code khi vi phạm; command report-only không được dùng làm bằng chứng gate đã vượt.

Pin source/catalog/enrichment/polygon/parser/graph revisions. Trước publish, kiểm current active còn khớp `base_active_snapshot_id`; nếu đã đổi, rebase/rebuild phần cần thiết và rerun gate. Không thay current active bằng candidate xây từ baseline đã cũ.

### B. Engine và DS04

Dùng checker độc lập, không gọi lại evaluator sản xuất. Giữ enumerable fixtures nhỏ ≤ 8 occurrences và property tests có seed replay. Kiểm positive cases đầy đủ dữ liệu, fixed anchors, opening windows, last-admission, overnight/timezone, directed/missing/stale route, repeat POI occurrences, missing duration, legacy snapshot/region resolution và search cutoff.

Kiểm retained/unplaced activity hiện hữu vẫn giữ reservation, context ngoài selection được bảo toàn và counts giải trình đủ requested IDs. `proposal_assessment` khác `resulting_plan_assessment`. Heuristic không cần chứng minh tối ưu toàn cục; tuyệt đối không được phát hành lời giải vi phạm invariant rồi gắn FEASIBLE.

DS04 phải đúng overlap `[start,end)`, touching boundary, nested overlaps, thiếu 35 phút ở ví dụ SRS, adjacency mơ hồ và mode chưa có. Kiểm 500 activities cùng overlap, full totals, paging 200/default, 500/max, TTL 10 phút, pinned evidence, version/draft/membership changes. Không dựng all-pairs route matrix cho DS04 hoặc truyền toàn bộ rendered warnings qua gRPC rồi mới cắt.

### C. Giao dịch Apply

Chạy PostgreSQL thật trên môi trường cách ly: permission hiện tại, version/TTL boundaries, concurrent same-key, different fingerprint, lost response retry, create dedupe, transaction rollback, outbox/receipt, no provider call trong transaction.

Kiểm `ORDER_ONLY` giữ giờ/ngày; `ORDER_AND_TIME` chỉ áp patches được chọn; cross-day dependency groups; chọn chỉ ngày 2, chỉ ngày 1 có CREATE hoặc cả hai không áp nhầm group. `NO_CHANGE` vẫn APPLIED/receipt nhưng không tăng version hoặc phát PlanUpdated. Preview/Ignore/validation không đổi Plan; packing/dress-code ALL và legacy manual reorder giữ tương thích.

### D. Luồng dữ liệu thật ở cả sáu địa bàn

Tự tạo test trips và chạy search→selection→snapshot→route self-host→preview→independent check→Apply→read-back cho từng vùng. Mỗi vùng cần ít nhất một proposal không rỗng dùng canonical records thật và route thật, gồm ít nhất hai routing nodes và một leg được dùng trong kết quả. Conditional do hours thiếu được chấp nhận nếu evidence/status đúng. Bộ synthetic hours phải mang nhãn test và ở DB cách ly; không đổi dữ liệu production để làm acceptance pass.

### E. Tải và suy giảm

Đo full catalog search riêng với selected-input solve. Kiểm dưới/đúng/vượt cap, cold/warm cache, concurrency, cancellation và overload. Các budgets/caps lấy từ constants đã freeze trong master/implementation, không tự đặt khác. Chứng minh queue bounded, Retry-After, remaining deadline, incumbent hợp lệ khi cutoff và payload size được kiểm soát.

Tắt OSRM/Travel có chủ đích trong môi trường test: Plan đọc/sửa vẫn hoạt động, DS04 temporal fallback vẫn trả kết quả đúng, missing travel rõ ràng. HTTP liveness không thay bằng chứng Travel gRPC. Ghi số liệu latency/CPU/RAM/disk thực đo cùng workload/config; không bịa throughput hoặc suy từ máy thử thành SLO đã cam kết. Có positive known-feasible case ở request cap dưới tải thấp tạo proposal không rỗng được verifier nhận; latency success/conditional tách 429/timeout/error, không vượt gate bằng toàn kết quả rỗng/lỗi nhanh.

### F. Vận hành và phát hành

Kiểm jobs refresh/resume, finite retries, idempotency và freshness. Kill/restart batch test phải tiếp tục phần thiếu, giữ phần hoàn tất và không nhân bản dữ liệu. Hoàn thiện logger/metrics/feature flags phù hợp hạ tầng hiện có.

Diễn tập migrate, atomic activation với CAS và rollback code/data/graph. Không undo Plan đã được người dùng Apply. Không sửa migration cũ, xóa volume hoặc restore đè DB đang có dữ liệu để làm test xanh.

Tạo `docs/implementation/travel-dss/design/OPERATIONS_RUNBOOK.md` đủ lệnh build/update/verify/activate/disable/rollback/resume theo implementation. `deployment/README.md` tham chiếu một runbook ngoài repo; chỉ dùng nội dung thực có và quyền được cấp, không giả định file đó đã được đọc.

## 6. Command registry và bằng chứng

Kiểm `COMMANDS.md` và `package.json` trước khi dùng một command. Giữ các gate nền build/contracts/unit/lint/DB/Trip và CI hiện có. Các command DSS dự kiến là `dss:test`, `dss:integration:test`, `dss:acceptance`, `dss:load`, `dss:resilience:test`, `dss:release:check`; nếu chưa có, triển khai command thật với target guard trước khi báo đã chạy. Không đưa tên command tưởng tượng vào evidence.

Mọi run ghi command thật, target, start/end time, exit code, code SHA hoặc SHA+diff fingerprint, input/config/data/graph hashes, artifact path/hash, kết quả và giới hạn. Lưu report Markdown gọn trong `evidence/`, cập nhật `EVIDENCE_INDEX.md`. Dữ liệu lớn, binary và raw logs dùng artifact location được cấu hình; không commit secrets hoặc raw Plan của người dùng.

Ghi rõ `PASS`, `FAIL`, `NOT_RUN` hoặc `BLOCKED` theo điều đã quan sát. Khi thiếu Docker/credential/network/target, hoàn tất phần độc lập còn làm được, nêu blocker cụ thể và giữ gate chưa đạt. Không dùng mock hoặc báo cáo lịch sử thay runtime evidence.

## 7. Quyền và điểm duyệt

Lời giao việc này cho phép thực hiện công việc giai đoạn 3 trong workspace và môi trường thử đã được cấp. Dùng `APPROVALS.md` cùng chỉ dẫn hiện tại để xác định các quyền khác. Không suy từ việc tôi đồng ý chiến lược thành quyền mua dịch vụ, gửi thông tin ra bên ngoài, push/merge hoặc deploy vào target chưa được cấp.

Hoàn tất release package trước khi cần tôi duyệt. Package phải có manifest, gate matrix, diff hành vi, số liệu từng địa bàn, capacity, limitations, target, exact deployment commands và rollback conditions. Nếu đã có quyền cho target/action đó, tiếp tục thực hiện, không hỏi lại từng bước thông thường.

`READY_FOR_APPROVAL` nghĩa release candidate đủ gate và sẵn sàng để duyệt phát hành. Chỉ ghi `DEPLOYED_VERIFIED` sau khi có deployment receipt và kiểm runtime trên đúng target. Phase lifecycle trong state vẫn dùng các trạng thái đã quy định ở `PHASE_GATES.md`; không gộp approval thành runtime success.

## 8. Checkpoint khi làm dài hoặc ngắt phiên

Trước job dài hoặc external mutation, ghi intent/checkpoint. Sau mỗi task hoặc bước có kết quả, cập nhật evidence và shared state bằng integrator. Ghi next safe command cụ thể, những việc không cần làm lại, process/job ID và cách kiểm trạng thái.

Nếu phiên bị ngắt giữa action và response, phiên mới phải đọc trạng thái external: schema_migrations cho migration; active snapshot/manifest cho activation; deployed artifact/health cho deploy; Apply receipt cho retry. Outcome chưa rõ không có nghĩa thất bại. Không retry action có side effect trước khi reconcile.

Không reset, force clean, bỏ thay đổi hoặc rewrite state để bắt đầu cho dễ. Khi model/effort đổi, đọc lại cùng các file và tiếp tục task còn dang dở, với evidence đã xác minh.

## 9. Kết thúc lượt và điều kiện hoàn thành

Tiếp tục cho tới khi G3 đạt và package sẵn sàng, hoặc chỉ còn blocker thật không thể giải quyết bằng quyền hiện có. Khi kết thúc, trả báo cáo tiếng Việt gồm:

- Candidate/target state và HEAD/revisions đã kiểm.
- Gate matrix và links evidence; phần nào chưa chạy phải nói rõ.
- Công việc thực sự đã hoàn thành, thay đổi còn dirty và task đang chờ.
- Kết quả dữ liệu/live acceptance của từng địa bàn.
- Deployment đã thực hiện hay chưa, approval còn thiếu nếu có.
- Checkpoint và next safe action để phiên tiếp theo không làm lại.

Không tuyên bố đã có UI frontend nếu chỉ bàn giao backend/contracts. Không yêu cầu tôi tự curation POI hoặc chạy kiểm thử thay agents. Bắt đầu bằng đọc state, reconcile rồi thực hiện task còn thiếu của P3.

## Quy tắc evidence và checkpoint áp dụng cho phiên này

Giữ writer ownership/expected-parent guard; STATUS ghi cuối sau checkpoint. Test/gate run pin code/config/build artifacts, ghi fingerprint đầu/cuối; không nhận PASS nếu source/dist đổi giữa run. Kiểm revalidation_required và dependency_ready của inputs hiện tại, không chỉ nhìn approval lịch sử. Ghi LOCAL_ONLY hoặc REMOTE_VERIFIED theo độ bền thực; local commit không chứng minh đã sao lưu sang nơi khác. Thực hiện các quy tắc này theo RESUME_PROTOCOL, không tự reset state hoặc tạo quyền push/upload chưa được cấp.
