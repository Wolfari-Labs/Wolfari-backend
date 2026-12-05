# Ba giai đoạn và điều kiện chuyển tiếp

## 1. Ý nghĩa của việc chia phase

P1 làm nền dữ liệu/provider/contract; P2 làm engine và tích hợp; P3 kiểm chứng khả năng phát hành và vận hành. Cả ba thực hiện cùng master đã được duyệt. Không có một phase “nghiên cứu để chọn lại hướng”, không có pilot và không lấy thiếu giờ mở cửa làm lý do ngừng xử lý catalog sáu vùng.

Mỗi phase có backlog đầy đủ ở file riêng. Bảng dưới là gate chung; chi tiết acceptance trong phase và [traceability](sources/REQUIREMENTS_TRACEABILITY.md) cùng áp dụng. Một report tổng PASS không được che một subgate bắt buộc FAIL/NOT_RUN/BLOCKED.

## 2. State thống nhất

| Loại | Giá trị | Nghĩa |
|---|---|---|
| Phase | NOT_STARTED | Chưa bắt đầu thực hiện theo pack |
| Phase | IN_PROGRESS | Đang làm; có task/next action rõ |
| Phase | BLOCKED | Không còn phần cần thiết có thể tiếp tục trong quyền/input hiện có; ghi blocker, phần đã hoàn tất |
| Phase | READY_FOR_REVIEW | Agent chứng minh gate kỹ thuật PASS, chuẩn bị package để chủ dự án duyệt |
| Phase | ACCEPTED | Chủ dự án đã chấp thuận package/chuyển pha; lưu tham chiếu quyết định thật |
| Task | TODO / IN_PROGRESS / BLOCKED / DONE | DONE có output/evidence; không tự tương đương gate phase PASS |
| Evidence/gate | PASS / FAIL / NOT_RUN / BLOCKED / UNKNOWN_OUTCOME | UNKNOWN_OUTCOME cần reconcile, không retry mù |
| Release | NOT_PREPARED / READY_FOR_APPROVAL / APPROVED / DEPLOYING / DEPLOYED_VERIFIED / ROLLED_BACK / BLOCKED | Tách readiness của artifacts khỏi trạng thái target |

Quyền chuyển phase và quyền phát hành production là hai việc khác nhau. Chủ dự án gửi prompt P2 sau khi G1 đã PASS và package không đổi có thể được ghi nhận là chấp thuận chuyển pha; không hỏi lại một quyết định đã rõ. Nếu G1 chưa PASS, ghi đúng gap, làm phần sửa cần thiết hoặc tiếp tục task độc lập được giao; không sửa state thành PASS vì đã nhận prompt P2.

## 3. G1 — Foundation/data/provider ready

Phải có đầy đủ:

1. Baseline/dirty tree/environment/input inventory thực, instruction chain và ownership được xác định.
2. `design/CONTRACT_FREEZE.md`, `DATA_MODEL.md`, `PROVIDER_CAPABILITIES.md` đã chốt từ code/requirements; domain types/shared constants/metadata cần P1 có implementation tương ứng.
3. Migration additive đã thử trên DB cách ly, checksum/readiness đúng, old rows và legacy user values được bảo toàn.
4. Planning facts/source/status truyền qua catalog → Places/selection → Trip snapshot resolver; region legacy/nhập tay được resolve đúng, không mất occurrence.
5. Pipeline xử lý toàn eligible records sáu vùng của releases đã pin; source disposition/mapping đầy đủ, field missing được thống kê đúng; jobs có checkpoint/resume.
6. Candidate composite hoàn tất; preserve ngoài scope/null-region, semantic checksums, strict gate và activation CAS được kiểm; candidate production chưa tự activate.
7. Matrix/leg adapter thực hiện directed/null/mode/profile/graph/freshness/snap/deadline policy; có self-host capability smoke trên môi trường được giao, không chỉ mocks.
8. Fixtures/checker nền và regression của phần P1 đã chạy; candidate/artifacts/checkpoints có locator+hash để P2 dùng lại.

Không cần mọi POI có hours/duration đầy đủ. Cần mọi bản ghi có disposition, mọi field scheduling có trạng thái và những dữ liệu bắt buộc được xử lý đúng. Nếu chưa lấy được full dataset vì access/resource thật thì G1 chưa PASS; agent hoàn tất phần độc lập, báo blocker cụ thể, không thay full scope bằng golden sample.

Output chuyển P2: source SHA, frozen contracts/policies, migration versions, candidate snapshot/base/revisions, graph/profile config, actual commands và evidence G1. G1 không tuyên bố DS02/DS04 runtime đã hoàn thành.

## 4. G2 — Engine và integration đúng hành vi

Phải có đầy đủ:

1. Pure core có temporal model/evaluator/search theo master, duration policy có nhãn, identity/context/caps đúng.
2. DS02 có replay/nearest-feasible/regret-2/improvement, incumbent/cutoff, reason trace và 100% input accountability; positive cases không trả toàn unplaced.
3. DS04 kiểm overlap/deficit/unknown/draft; 500-activity pagination có pinned input/evidence, TTL và current-access/version checks.
4. Gateway → Trip → Travel gọi thực được APIs mới, dispatcher/RPC/DTO/error mapping/OpenAPI/catalog/generated artifacts đồng bộ.
5. Preview/Ignore/validation không ghi Plan; Apply chỉ server proposal và selected atomic dependency groups, giữ đúng resulting Plan assessment, fixed/unplaced reservations và global ordering.
6. Real PostgreSQL tests chứng minh current permissions, version/TTL, concurrent replay, reused key khác payload, rollback, NO_CHANGE, outbox và CREATE không trùng.
7. Provider/Travel degradation paths đúng trong integration; legacy Plan/manual reorder/packing/dress-code không regression.
8. Independent checker và acceptance cases P2 đã chạy, meaningful tests có counterexample/seeds; không gọi evaluator sản xuất để tự chứng minh.

G2 vẫn cần chạy thực các integration chức năng trong phase, không hẹn toàn bộ sang P3. P3 dùng final candidate để kiểm coverage/live-data/performance/operation rộng và phát hành, không làm nốt một engine còn stub.

## 5. G3 — Release candidate và vận hành

| Subgate | Bằng chứng bắt buộc |
|---|---|
| G3-DATA | Full-scope reconciliation, preserve ngoài scope/null, quality states, strict gate, baseline CAS còn đúng |
| G3-ENGINE | Verifier độc lập, positive/boundary/property cases, không vi phạm invariant |
| G3-TX | Real PostgreSQL race/retry/version/TTL/NO_CHANGE/rollback tại candidate |
| G3-RUNTIME | Cả sáu vùng có proposal không rỗng từ POI thật, ≥2 routing nodes và ≥1 leg thật được dùng, Preview→Apply→read-back; conditional hours được chấp nhận |
| G3-LOAD | Catalog vs selected solve đo riêng; caps/budgets/queue/paging/cancellation; positive known-feasible case ở cap dưới tải thấp tạo proposal không rỗng được verifier nhận; latency tách success/conditional khỏi lỗi; workload và hardware công bố |
| G3-OPS | Provider failure vẫn Plan CRUD/temporal; jobs/resume/migration/activation/rollback được diễn tập; runbook tự đủ |
| G3-RELEASE | Candidate manifest/SHA/hashes/CI/known limitations khớp; không gate bắt buộc thiếu evidence |

G3 PASS tạo `READY_FOR_APPROVAL`: artifacts đủ để chủ dự án duyệt. Chỉ khi có ủy quyền cho target+candidate cụ thể, agent mới deploy/activate theo runbook; kiểm runtime sau đó mới ghi `DEPLOYED_VERIFIED`. Không ghi “đã triển khai” khi chỉ có Compose config hoặc lệnh chưa chạy. Nếu target chưa được giao, agent bàn giao candidate sẵn phát hành và ghi release authorization pending, không giả G3 technical failure vì chưa có quyết định deploy.

## 6. Reuse evidence và gate invalidation

Gate result gắn code/config/schema/data/graph input set. HEAD thay chỉ vì cập nhật state/docs không bắt buộc chạy lại expensive ingest. Code evaluator đổi invalidates core/output tests liên quan; proto/error mapping đổi invalidates contract/API integration; parser/taxonomy/scope/identity đổi invalidates data outputs phụ thuộc; graph/profile đổi invalidates route evidence/cache và live cases.

Khi phase sau sửa nền của phase trước, ghi dependency invalidation, bổ sung regression và chạy lại đúng subgates bị ảnh hưởng. Không xóa report cũ; nó vẫn là lịch sử cho input cũ. Gate tổng phase cũ cần ghi `revalidation_required` cho input mới tới khi có evidence bổ sung; approval cũ không tự duyệt một candidate khác. STATUS phải hiện gate_input_fingerprint, gate_report_ref, revalidation_required và invalidated_by; dependency_ready=false khi còn revalidation, kể cả phase từng ACCEPTED.

## 7. Gói để chủ dự án duyệt

Theo `templates/PHASE_REVIEW.md`: scope đã hoàn thành, thay đổi behavior, commit/diff, gate matrix, data/provider revisions, known limitations, actual commands/results, câu hỏi quyết định còn lại và rollback. Không gửi một danh sách việc người dùng phải tự test để thay evidence.

Gói release dùng thêm `templates/RELEASE_APPROVAL.md`: target cụ thể, artifact hashes, migration/data/graph actions, estimated resource impact từ phép đo, exact execution/stop/rollback steps, approval coverage. Một approval đang có được dùng lại đúng scope; không xin lại từng command đã nằm trong gói được duyệt.
