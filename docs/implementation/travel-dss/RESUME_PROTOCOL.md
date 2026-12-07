# Khôi phục phiên, checkpoint và tiếp tục an toàn

## 1. Mục tiêu

Một agent mới phải xác định được: đang ở phase/task nào, cái gì đã thực hiện, bằng chứng ở đâu, input nào đã đổi, thao tác nào chưa rõ outcome và bước tiếp theo có thể làm. Nó không cần chat của phiên cũ để đoán những dữ kiện này.

Checkpoint không bảo đảm process/tool còn chạy sau disconnect và không tự lưu file ignored lên remote. Nó là bản ghi để kiểm chứng lại trạng thái. Source code, artifacts có hash và durable receipts là bằng chứng; lời kể của agent chỉ là chỉ mục.

## 2. Files và single writer

| File | Vai trò |
|---|---|
| `state/STATUS.md` | Điểm vào nhỏ, phase/release state và pointer tới checkpoint đã commit theo protocol |
| `state/checkpoints/CP-...md` | Bản chụp tự đủ, append-only; ghi đầy đủ input/output/đang chạy/next action |
| `state/TASK_BOARD.md` | Projection tiến độ task và owner, dễ scan |
| `state/HANDOFF.md` | Projection cho phiên tiếp theo; không thay checkpoint |
| `state/EVIDENCE_INDEX.md` | Run/report/artifact index và input hashes/relevance |
| `state/RUN_LOG.md` | Nhật ký ngắn các lần chạy/chuyển trạng thái có ý nghĩa |
| `state/DECISIONS.md` | Quyết định, căn cứ, người quyết định và phạm vi hiệu lực |
| `state/APPROVALS.md` | Ủy quyền thực sự đã nhận và candidate/target được bao phủ |

Chỉ integrator cập nhật shared state. Worker có report/task artifact riêng và gửi về; không cùng ghi STATUS. Mọi projection ghi `checkpoint_id` tương ứng để phát hiện cập nhật dang dở.

P1-01 phải thiết lập exclusive writer claim phù hợp môi trường, không chỉ ghi câu “tôi là integrator”. Với local Git worktrees, dùng lock atomically acquired trong Git common directory, lưu owner/session token và process/heartbeat identity; không dùng một lock riêng mỗi worktree rồi tưởng đã khóa toàn repo. Ghi shared state dưới lock và kiểm expected parent checkpoint + ownership token ngay trước commit marker. Writer đã mất ownership hoặc parent thay đổi phải dừng update và reconcile, không last-write-wins. Lock hết heartbeat không tự cho phép xóa: xác minh owner đã dừng/được bàn giao rồi mới takeover và ghi decision. Cross-host không được giả lock filesystem local là distributed lock; chỉ một integration workspace/owner được giao, các workers gửi artifacts. Không cần thêm service mới cho cơ chế này.

## 3. Khi nào phải checkpoint

- Sau bootstrap/reconcile đầu phiên, sau một task hoặc milestone có output kiểm chứng được.
- Trước và sau ingest/enrichment/build/DB integration/load kéo dài; có job heartbeat trong thời gian chạy.
- Trước và sau migration, activation, deployment, Apply acceptance hoặc mutation mà timeout có thể không phản ánh outcome.
- Trước chuyển branch/worktree/merge/rebase, trước đổi model/effort hoặc giao worker khác.
- Khi phát hiện blocker, test fail mới, outcome chưa biết, candidate baseline đổi; trước khi kết thúc phiên hoặc sắp hết context.

Không chờ “xong cả phase” mới ghi state. Trong đợt chạy dài, mỗi khoảng 5–10 phút hoặc mỗi checkpoint chunk có ý nghĩa ghi progress nhẹ, tùy engine/tool hỗ trợ; tránh tạo hàng trăm commit chỉ để ghi heartbeat. Heartbeat không được ghi PASS cho chunk chưa commit output.

## 4. Nội dung checkpoint bắt buộc

Theo `templates/CHECKPOINT.md`, tối thiểu có:

1. Checkpoint ID, parent ID, created_at UTC, phase/task và integrator/worker ownership.
2. Repo root/branch/worktree, actual HEAD/base SHA, dirty/untracked file inventory và input fingerprint. Không lưu secret trong patch/report.
3. Master/pack/contract/policy revisions; migration versions+checksums, dataset/catalog/enrichment/boundary/graph/profile revisions.
4. Tasks DONE có output/evidence refs; tasks IN_PROGRESS/BLOCKED; chặn cụ thể và phần độc lập còn làm được.
5. Exact commands đã chạy, exit/outcome, reports/artifacts/checksums, tests chưa chạy và lý do.
6. Running processes/jobs: host/target fingerprint, PID/start identity nếu có, tool session/job/lease ID, command/input fingerprint, heartbeat, stdout/artifact location. Không chỉ lưu PID.
7. Mutation journal: intent, before state, operation/idempotency ID, expected effect, observed receipt hoặc UNKNOWN_OUTCOME.
8. Last completed durable step, next safe action/command, thứ tự reconcile cần thiết, việc **không cần làm lại** kèm căn cứ.
9. Decisions/approvals đang có và còn cần; không ghi approval từ suy đoán.

Dirty fingerprint phải bao phủ tracked diff và nội dung untracked files trong scope chưa được commit, loại `.env`, cache, secret và output nặng. Nếu chưa có công cụ hash scope tin cậy, ghi explicit file hashes + paths; không điền một hash giả. Test input fingerprint tách metadata state để checkpoint mới không vô hiệu tests chỉ vì STATUS đổi. Gate run pin nguồn/config/build inputs trước chạy; ghi cả executable/dist/container artifact hash thực được dùng và kiểm fingerprints đầu/cuối. Không sửa/merge/build lại vào worktree hoặc target của run đang lấy evidence. Nếu inputs thay giữa run, không nhận PASS cho một candidate trộn; rerun đúng phần ảnh hưởng sau khi pin lại.

## 5. Ghi checkpoint để chống mất phiên giữa nhiều file

1. Integrator lấy exclusive writer claim/lock, kiểm ownership token và expected parent checkpoint. Nếu đã có writer còn hoạt động, không tranh ghi. Chuẩn bị checkpoint đầy đủ với parent/current revision.
2. Ghi checkpoint mới vào temp file cùng thư mục, đóng/flush rồi rename sang tên final chưa tồn tại. Không sửa checkpoint đã phát hành; correction là checkpoint mới trỏ parent.
3. Cập nhật TASK_BOARD/HANDOFF/EVIDENCE_INDEX/RUN_LOG theo checkpoint mới, mỗi file bằng temp+rename khi phù hợp. Giữ append history của approvals/decisions.
4. Sau khi xác nhận lại ownership token/expected parent dưới lock, **ghi STATUS cuối cùng**, đặt pointer + hash checkpoint mới. Đây là commit marker của state protocol, không phải transaction DB hay Git commit.
5. Release writer lock theo owner token sau khi ghi xong. Trên nhánh P2/P3, giữ checkpoint cùng milestone đã kiểm thử. Worker có thể lưu local recovery commit trong worktree riêng. Nếu dirty work cần giữ, ghi rõ và bảo toàn; không ép sửa code dở thành code xanh để có commit đẹp.

Nếu crash trước bước 4, STATUS có thể còn trỏ checkpoint trước. Phiên sau tìm orphan checkpoint mới, kiểm tính đầy đủ/hash/evidence với filesystem/runtime; chỉ promote sau reconcile. Không chọn file mới nhất theo mtime rồi mặc định tin nó. Nếu checkpoint và projections lệch, checkpoint được STATUS trỏ tới là điểm bắt đầu, sau đó reconcile thực tế và tạo checkpoint mới; không xóa công việc mới chỉ vì pointer cũ.

## 6. Startup/resume bắt buộc

### A. Đọc và bảo toàn

Đọc instruction chain, README/RULES, STATUS, checkpoint, HANDOFF, task board, quyết định/approval liên quan. Kiểm repo root thật, branch, worktrees và dirty/untracked changes. Không checkout/reset/clean, không cài lại pack đè state.

### B. Đối chiếu inputs

So HEAD và working-tree input hashes với checkpoint; đọc diff có liên quan. Kiểm source releases, catalog/base snapshot, migration checksums, graph/profile và contract policy revisions. Source release mới xuất hiện không bắt buộc đổi candidate đang được nghiệm thu; đổi có chủ đích cần manifest mới và invalidation phù hợp.

### C. Đối chiếu đang chạy và outcome

Kiểm process identity/lease/heartbeat và output thật. Nếu job vẫn chạy đúng input/target, attach/poll thay vì spawn bản sao. Nếu job đã xong, lấy receipt/report trước khi retry. Nếu job mất nhưng có committed chunks, resume từ checkpoint idempotent; không xóa output để bắt đầu lại.

### D. Xác thực DONE/evidence

Mỗi task dự kiến bỏ qua phải có artifacts truy cập được/hash đúng và dependencies còn phù hợp. Nếu chỉ có checkbox DONE, code chưa có hoặc command không thực sự chạy assertions, downgrade theo bằng chứng và làm phần còn thiếu. Giữ lịch sử vì sao kết quả trước không dùng được.

### E. Chọn bước tiếp theo

Ghi một reconcile summary ngắn: đang phase/task nào; cái gì được tái sử dụng; cái gì invalidated; unknown outcome nào cần kiểm; next safe action. Sau đó thực hiện, không dừng ở việc mô tả kế hoạch. Khi blocker chỉ ảnh hưởng một nhánh, tiếp tục task độc lập còn được ủy quyền.

## 7. Không retry mù các thao tác sau

| Thao tác bị ngắt | Đọc trước khi retry |
|---|---|
| Tải file | File partial/final, checksum/source version, range/resume support; không coi file tồn tại là complete |
| Build/import/enrichment | Job/run ID, chunk checkpoint, target candidate status, upsert/idempotency receipt; không append trùng |
| Migration | `schema_migrations` và checksum ở đúng DB; runner/transaction/lock state; không tự chèn receipt |
| Snapshot activation | Current active, target/base revision, activation receipt/audit; candidate từ base cũ không publish đè |
| Apply acceptance | Trip/recommendation/apply_request_id/fingerprint và receipt; giữ key cũ cho retry cùng request |
| Deploy | Artifact đang chạy, config hash, deployment log/receipt, health + RPC; timeout không chứng minh deploy thất bại |
| Git merge/rebase/commit | Git operation state, HEAD/diff/index; không lặp cherry-pick hoặc hard reset |
| Test/load process | Job identity và completed report/assertion count; không coi tool session mất là test FAIL hoặc PASS |

Lấy được receipt success thì cập nhật outcome và tiếp tục. Chứng minh chưa có effect thì retry theo contract/idempotency. Chưa đủ chứng cứ giữ UNKNOWN_OUTCOME, điều tra bằng read-only actions; không dùng “thử lại xem sao” với mutation.

## 8. Invalidation có giới hạn

| Thay đổi | Phần cần xem xét lại |
|---|---|
| Chỉ state/docs không thay requirement | Documentation/link checks; giữ runtime evidence nếu input set không đổi |
| Core/time/duration/algorithm | Unit/property/verifier và API outputs phụ thuộc |
| Proto/validator/error mapping | Contract generation/compatibility và affected API integration |
| Schema/receipt/Apply guard | Migration/readiness + PG concurrency/rollback + legacy compatibility |
| Parser/taxonomy/matching/boundary | Data outputs của revision ảnh hưởng, strict gates và selected live cases |
| Graph/profile/cache policy | Namespace cache, route evidence, mode/failure/live acceptance |
| Active snapshot thay | CAS/rebase/delta và data gates; không nhất thiết tải lại raw không đổi |

Document reason cho reuse hoặc rerun. Một green suite ở SHA cũ không tự chứng minh code mới; một SHA mới chỉ chứa checkpoint cũng không buộc chạy lại full ingest. Release gate cuối vẫn theo candidate manifest đã khóa.

## 9. Khôi phục khi mất workspace hoặc mất state

Ghi durability_status: LOCAL_ONLY hoặc REMOTE_VERIFIED cho source/checkpoint/artifact set, cùng durable locator, commit/archive hash và lần kiểm truy cập. Local Git commit chỉ giúp giữ lịch sử trên máy đó; không tự bảo đảm recovery khi cả workspace mất. Khi đã có quyền push/upload đúng nơi, agent lưu bản bền vững và xác minh; nếu chưa có, giữ LOCAL_ONLY, không tự cấp quyền hoặc hứa khôi phục từ một object không còn.

Khôi phục repository từ commit/branch hợp lệ được giao, tải artifacts từ locator đã ghi và verify hashes. `.local` có thể không còn; khi đó dùng pinned source recipe để rebuild đúng phần thiếu. Không tuyên bố resume từ một artifact không truy cập được.

Nếu checkpoint/state mất nhưng code/runtime còn: inventory đọc-only, so Git history, schema/data receipts và CI reports, tạo recovery checkpoint với nguồn evidence rõ. Không tự biến mọi task thành TODO hoặc DONE. Nếu access không đủ để xác định một mutation, báo blocker đúng target và làm phần độc lập.

Nếu session cũ còn được công cụ resume thì có thể dùng để đọc thêm lịch sử, nhưng vẫn chạy protocol này. Thay model hoặc mở chat mới không đổi phase/task ID và không tạo một chiến lược mới.

## 10. Kết thúc phiên

Trước final reply, state phải có checkpoint hiện tại, tasks/evidence đã cập nhật, jobs đang chạy được nhận diện, next safe action và những việc không cần lặp. Báo ngắn cho người dùng: phase/task, kết quả kiểm chứng, blocker hoặc gate, vị trí checkpoint. Không nói “đã xong” nếu mới code mà required tests chưa chạy; không giao lại việc thao tác kỹ thuật cho người dùng khi agent còn có thể thực hiện.

[Quy trình Git và Definition of Done bắt buộc cho mọi task](GIT_WORKFLOW.md).
