# Wolfari Travel DSS — điểm vào của execution pack

P2 và P3 dùng chung `integration/travel-dss-p2-p3` từ baseline `2231034`. Xem [Git Workflow](GIT_WORKFLOW.md) và [bàn giao hiện tại](state/HANDOFF.md) trước khi nhận việc.

| Thuộc tính | Giá trị |
|---|---|
| Pack | WOLFARI-DSS-EXECUTION-PACK |
| Version | 1.0 |
| Ngày soạn | 05/12/2026, Asia/Saigon |
| Baseline đã đối chiếu | a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f |
| Chiến lược đã được chủ dự án chấp thuận | [MASTER_STRATEGY.md](MASTER_STRATEGY.md) |
| Người thực hiện | Agents; một integrator và các workers theo khả năng môi trường |
| Người dùng | Duyệt package, ngoại lệ cần quyết định và phát hành được đề nghị cụ thể |

Đây là bộ hướng dẫn thực thi cho ba giai đoạn. Các file state ban đầu phản ánh **chưa triển khai theo pack**, không phải khẳng định repo chưa có các nền tảng đã đọc. Chiến lược được giữ nguyên; pack phân rã công việc và bổ sung cách bàn giao, không mở một hướng sản phẩm khác.

## 1. Đọc theo thứ tự

1. Hướng dẫn `AGENTS.md`/`AGENTS.override.md` thực sự áp dụng cho working directory và files sẽ sửa.
2. [Quy tắc agents](AGENT_RULES.md) và [khôi phục phiên](RESUME_PROTOCOL.md).
3. [STATUS](state/STATUS.md), checkpoint được trỏ tới, [HANDOFF](state/HANDOFF.md), [TASK_BOARD](state/TASK_BOARD.md), [DECISIONS](state/DECISIONS.md), [APPROVALS](state/APPROVALS.md).
4. [Phases và gates](PHASE_GATES.md), tài liệu giai đoạn đang được giao và [traceability](sources/REQUIREMENTS_TRACEABILITY.md).
5. MASTER_STRATEGY đầy đủ khi bắt đầu module/giai đoạn lần đầu. Khi resume, đọc lại các quyết định và mục liên quan task, các delta đã được duyệt; không dựa vào trí nhớ phiên trước.
6. [Repo map](REPO_MAP.md), [commands](COMMANDS.md), source code và tests cần cho task. Không đọc toàn repo trước mọi edit.

Nếu STATUS chưa được khởi tạo, chạy preflight đọc-only rồi tạo checkpoint đầu tiên theo RESUME_PROTOCOL. Nếu STATUS đã có tiến độ, **không ghi đè bằng template ban đầu**.

## 2. Ba giai đoạn

| Giai đoạn | Kết quả chính | Điều kiện chuyển tiếp |
|---|---|---|
| [P1 — Foundation and data](phases/PHASE_1_FOUNDATION_AND_DATA.md) | Hợp đồng/domain/schema nhất quán; pipeline toàn sáu vùng; dữ liệu có provenance; matrix adapter; candidate và fixtures dùng được | G1 PASS theo evidence, gói review rõ và được chấp thuận chuyển pha |
| [P2 — Engine and integration](phases/PHASE_2_ENGINE_AND_INTEGRATION.md) | DS02/DS04 chạy trong Gateway → Trip → Travel, typed proposal/Apply đúng, kiểm thử chức năng và PostgreSQL thật | G2 PASS, không còn lỗi tính đúng/giao dịch trọng yếu |
| [P3 — Validation and release](phases/PHASE_3_VALIDATION_AND_RELEASE.md) | Nghiệm thu đủ sáu vùng, tải/failure/rollback, jobs/runbook/CI, release candidate có thể phát hành | G3 PASS → READY_FOR_APPROVAL; triển khai được ủy quyền và kiểm chứng → DEPLOYED_VERIFIED |

Không có pilot ẩn trong P1. Fixture nhỏ là công cụ kiểm thử; catalog được xử lý toàn scope các nguồn/releases đã chọn. Không chuyển phần triển khai chưa xong của P2 thành một dòng “P3 sẽ test” để coi G2 đạt.

## 3. File nào là nguồn sự thật

| Loại | Nguồn | Cách sử dụng |
|---|---|---|
| Yêu cầu và quyết định được chấp thuận | MASTER_STRATEGY + chỉ đạo mới của người dùng + DECISIONS được chấp thuận | Điều khiển behavior; không tự thay để giảm việc |
| Hành vi hiện tại | Source/runtime tại HEAD thực tế | Phân biệt baseline với behavior cần sửa |
| Kế hoạch và nghiệm thu | phases/, PHASE_GATES, traceability | Chỉ dẫn thực hiện và gate |
| Trạng thái tác nghiệp | STATUS trỏ checkpoint; TASK_BOARD/HANDOFF là projection | Giúp tiếp tục, phải được đối chiếu bằng evidence |
| Bằng chứng | EVIDENCE_INDEX và reports/artifacts theo run ID, SHA, hashes | Chứng minh cái gì đã chạy, khi nào và trên input nào |
| Context lịch sử | [ORIGINAL_REPO_CONTEXT.md](sources/ORIGINAL_REPO_CONTEXT.md) | Số liệu/nhận định của nguồn cung cấp; không phải kết quả test mới |

Nếu master chưa quy định một chi tiết mapping wire, P1 chốt trong `design/CONTRACT_FREEZE.md` mà giữ nguyên nghĩa sản phẩm và tương thích repo. Tài liệu design mới không được tự lật quyết định master. Exception phải ghi phạm vi và evidence; chỉ đưa người dùng quyết định nếu thực sự cần thay quyết định đã chốt.

## 4. Quy ước đặt tài liệu vào repo

- Canonical root của pack là `docs/implementation/travel-dss/`. **Không đặt vào `docs/agents`**: baseline `.gitignore` bỏ qua đường đó.
- Root `AGENTS.md` chỉ chứa hook ngắn. Nếu đã có file, ghép block được đánh dấu; không thay toàn bộ hướng dẫn hiện hữu. Không xóa `AGENTS.override.md` để buộc tool dùng hook mới.
- `docs/README.md` thêm một link tới file README này trong mục thiết kế chức năng, không thay toàn bộ index.
- `phases/` là context thực thi; `prompts/` là ba prompt giao việc. `design/` chứa quyết định kỹ thuật thực tế được P1/P2 tạo, không đặt report PASS giả.
- `state/` và báo cáo Markdown đã lọc trong `evidence/` được version-control. Raw data, DB dump, secrets, log nhạy cảm và output nặng đặt `.local/dss/` hoặc artifact storage đã cấu hình.
- Giữ tên file trong pack để các prompt dùng ổn định. Đường dẫn trong tài liệu tính từ repo root nếu đặt trong code span; link Markdown tương đối tính từ file đang đọc.

## 5. Cách bắt đầu và tiếp tục

Chủ dự án đặt bundle `WOLFARI_DSS_EXECUTION_PACK.md` trong `.local/dss/install/` và gửi [prompt P1](prompts/PHASE_1_PROMPT.md). Agent cài các nội dung Markdown theo manifest, bảo toàn files hiện có, rồi làm P1. Sau G1 và review, dùng [prompt P2](prompts/PHASE_2_PROMPT.md); sau G2 dùng [prompt P3](prompts/PHASE_3_PROMPT.md).

Sau interruption, gửi lại prompt của **giai đoạn đang dở**. Prompt bắt buộc resume, không mặc định khởi động lại. Lệnh resume/session ID của công cụ chỉ tiện tìm chat; trạng thái bền vững của repo và receipt vẫn là căn cứ tiếp tục.

Một giai đoạn có thể kéo dài qua nhiều phiên. Không có yêu cầu hoàn thành mọi việc trong một context window, cũng không coi việc hết phiên là giai đoạn đã hoàn thành.

## 6. Model và công sức của người dùng

Mặc định dùng model người dùng đã chọn: Codex Astra 6.2, effort High. Giữ High cho intake, code thông thường, tests, data jobs và runbook. Extra High là lựa chọn cho một task có rủi ro suy luận cụ thể: transaction race chưa giải được, dependency xuyên ngày, evaluator/independent checker bất đồng, hoặc migration/compatibility có nhiều ràng buộc.

Agent ghi task, counterexample và câu hỏi cần giải trước khi đề nghị đổi effort. Không đổi model/effort bằng cách đoán một config key hoặc model ID. Người dùng chọn trong giao diện đang dùng; không cần thay sandbox/approval policy để làm module.

Người dùng không phải duyệt từng POI, nhập giờ, tự chạy commands hoặc làm công việc kiểm chứng thay agents. Khi có chặn thật bởi access/credential/resource, agent hoàn tất phần độc lập trước rồi trình gói cần quyết định cụ thể.

## 7. Nguồn hướng dẫn Codex

`AGENTS.md` là điểm hướng dẫn được Codex nhận diện; các tên STATUS/HANDOFF của pack là quy ước của Wolfari, không phải tính năng tự lưu bộ nhớ của model. Xem [hướng dẫn prompting chính thức](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide) và [hướng dẫn giữ instructions phù hợp task](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra). Prompt luôn yêu cầu đọc state tường minh, nên việc tiếp tục không phụ thuộc model tự nhớ chat.
