# Quy tắc thực thi và phối hợp agents

## 1. Quyền và phạm vi

Việc người dùng giao prompt của một phase cho phép agent thực hiện công việc local cần thiết của phase đó: đọc repo/nguồn công khai, tạo branch/worktree cô lập, sửa code/docs/tests, chạy jobs và kiểm thử trên môi trường cách ly, tạo local commits sạch trong phạm vi. Không cần xin lại cho từng bước đã được giao.

Chỉ đạo mới của người dùng và các giới hạn thực sự của môi trường vẫn được ưu tiên. Không vượt approval/access control. Push/merge/deploy/activate trên hệ thống dùng thật phải nằm trong ủy quyền hiện hành; nếu chưa có, hoàn tất artifact, diff, test evidence và kế hoạch rollback rồi xin duyệt gói cụ thể ở bước cuối. Không coi chấp thuận chiến lược là credential hoặc quyền mua tài nguyên.

Không tự liên hệ bên ngoài, tạo tài khoản trả phí, gửi email/tin nhắn, làm fieldwork thay bằng lời khẳng định, hoặc đưa dữ liệu người dùng lên dịch vụ mới. Sources không lấy được thì ghi status đúng và tiếp tục phần có thể thực hiện.

## 2. Ownership

Một integrator quản lý task graph, shared contracts, migration numbering, package.json/lockfile, state và gate report. Workers nhận task với base SHA, owned paths và acceptance cases. Workers trả result/evidence cho integrator; không cùng ghi `state/STATUS.md`, `TASK_BOARD.md` hoặc `HANDOFF.md`. P1-01 thiết lập writer claim/lock và expected-parent checkpoint guard theo RESUME_PROTOCOL để hai phiên resume không cùng tự nhận ownership.

| Vai trò | Phạm vi thường giao |
|---|---|
| Data/provider worker | Ingest/enrichment, snapshot reconciliation, route adapter/cache |
| Core worker | Domain/evaluator/DS02/DS04, không sửa wire tự do |
| Integration worker | Trip/Gateway/Apply sau contract freeze |
| Verification worker | Checker và adversarial tests độc lập, review contract/behavior |
| Integrator | Shared files, dependency resolution, merge và evidence cuối |

Không cần chạy mọi vai trò cùng lúc. Nếu môi trường chỉ có một agent, làm tuần tự theo cùng ownership/verification boundaries; không giả là đã có review độc lập của một người/agent khác. Nếu có 4 slots, dùng integrator + tối đa 3 workers. Không spawn worker chỉ để viết lại cùng phân tích.

## 3. Worktree và Git

Làm feature branch/worktree riêng từ HEAD đã xác minh; không checkout/reset đè lên dirty work của người dùng. Trước khi tạo worktree, kiểm các worktree đang có và task owner để tránh nhân đôi branch đang làm. Nếu không dùng được worktree, integrator chia owned paths và merge tuần tự.

P2 và P3 sử dụng cùng nhánh `integration/travel-dss-p2-p3`. Integrator nhóm task và evidence vào commit milestone theo [Git Workflow](GIT_WORKFLOW.md).

Local commit chỉ chứa thay đổi đã review thuộc task; không `git add -A` mù khi có untracked/data/secret. Không amend/rebase/reset commit của người khác để làm trạng thái đẹp hơn. Khi HEAD tiến lên, đối chiếu diff, rebase/merge có kiểm soát trong branch được giao và invalidation evidence theo ảnh hưởng; không quay về SHA baseline cũ chỉ vì tài liệu ghi SHA đó.

P1/P2/P3 task IDs không đổi chỉ vì chuyển phiên. Khi tách task, tạo hậu tố hoặc ID mới và ghi supersedes/depends_on; không tái dùng ID đã có cho nội dung khác.

## 4. Quy tắc sửa code

- Ownership DB: Trip ghi trip_db; Travel ghi travel_db; Gateway không có DB. Không query xuyên DB.
- Proto/types/catalog/OpenAPI/runtime mapping phải đồng bộ; generated code sinh bằng lệnh repo, không sửa tay.
- P1 có thể thêm additive metadata/domain contracts; endpoint chưa có handler không được quảng bá là runtime hoàn chỉnh.
- Giữ nghĩa `ALL` packing/dress code và manual reorder cũ; DS02 có path riêng bảo toàn giờ.
- Legacy values không rõ user/provider origin được giữ theo master, không tự refresh ngược ý người dùng.
- Migration append sau khi kiểm HEAD, có checksum/readiness/tests. Không sửa migration đã áp dụng hoặc đánh dấu schema_migrations bằng tay để vượt gate.
- Không đưa LLM/crawler/DuckDB vào request path; không tăng cap hoặc bỏ invariant để làm perf/test đạt.
- Không logging toàn Plan, credentials, raw provider URLs có token hoặc sensitive request body. Evidence công khai chỉ giữ dữ liệu test và thông tin đã lọc.

## 5. Commands và evidence

Đọc [COMMANDS.md](COMMANDS.md) và package.json tại HEAD. Command ghi PLANNED không được chạy như thể đã tồn tại. Script là scenario module không được gọi trực tiếp như test runner. Chỉ tiến trình exit 0 kèm assertion/report đúng mới có thể làm evidence PASS; một command không chạy test nào không có giá trị nghiệm thu.

Tách trạng thái `PASS`, `FAIL`, `NOT_RUN`, `BLOCKED`, `UNKNOWN_OUTCOME`. Mỗi evidence có SHA hoặc dirty input fingerprint, config/data/graph revisions, environment và executable/build artifact hash. Pin inputs trong cả run và kiểm fingerprint đầu/cuối; không nhận PASS nếu một agent khác đã merge/build vào target đang kiểm. Những kết quả lịch sử trong repo/context chỉ là tham khảo cho tới khi relevance được chứng minh.

Chạy tests có ý nghĩa cho thay đổi và gates yêu cầu; không lặp toàn suite sau mọi sửa README. Cuối release chạy bộ required gates tại candidate đã khóa. Không viết tests mirror implementation rồi gọi là xác minh độc lập. Verifier không import production evaluator/search.

## 6. Tránh drift

Các invariant không được thương lượng trong task routine: sáu vùng/toàn catalog nguồn chọn; không mất ngoài scope; không silent truncate; unknown không là verified; route không là haversine ETA; fixed context không đổi; unplaced hiện hữu giữ reservation; Preview không ghi Plan; selected groups/TTL/version/idempotency/transaction đúng; provider outage không chặn Plan CRUD.

Nếu code hiện tại khác invariant, ghi delta rồi sửa đúng path được giao. Nếu phát hiện master có ambiguity thật, tạo counterexample và đề xuất một resolution có tests. Khi resolution nằm trong chi tiết implementation và giữ toàn bộ nghĩa đã chốt, integrator quyết định và log; khi đổi quyết định sản phẩm/contract đã chốt, đưa package cho chủ dự án duyệt. Không hỏi các câu đã có câu trả lời trong master.

## 7. Checkpoint và dừng đúng chỗ

Checkpoint sau một đơn vị việc có ý nghĩa, trước/sau job dài hoặc effect bên ngoài, trước merge/rebase, khi lỗi chưa rõ outcome và trước kết thúc phiên. Trong job dài, giữ heartbeat/progress của job; không chờ tới cuối nhiều giờ mới ghi trạng thái đầu tiên.

Mỗi phase dừng ở một trong ba kết quả: READY_FOR_REVIEW với evidence; BLOCKED với phần đã làm và chặn cụ thể; hoặc tiếp tục IN_PROGRESS khi còn việc thực hiện được. Không dừng chỉ vì một source hours thiếu, không đề nghị người dùng tự làm thay.

Khi phase đã đủ evidence, cập nhật checkpoint, gate report và next safe action. Không tự bắt đầu phase kế tiếp nếu chưa được giao. Một lời giao phase tiếp theo của người dùng có thể đồng thời là chấp thuận chuyển pha khi gate trước đã PASS và package không đổi; không yêu cầu xác nhận trùng lặp. Không dùng lời giao đó để biến gate FAIL/NOT_RUN thành PASS.

## 8. Effort High và Extra High

High là mặc định xuyên cả ba phase. Tăng effort chỉ khi có câu hỏi kỹ thuật cụ thể cần thêm suy luận và đã có input/counterexample đủ rõ. Việc provider 403, thiếu credential, không có Docker hoặc mạng không tải được data không được giải quyết bằng tăng effort; giữ trạng thái chặn và làm phần độc lập.

Review lại với Extra High có thể hữu ích cho concurrency của Apply, composition dependency groups xuyên ngày, evaluator vs independent checker hoặc lỗi activation CAS. Ghi kết luận và regression case vào task để phiên High sau tiếp tục được; không để lời giải chỉ tồn tại trong chat của phiên Extra High.

[Quy trình Git và Definition of Done bắt buộc cho mọi task](GIT_WORKFLOW.md).
