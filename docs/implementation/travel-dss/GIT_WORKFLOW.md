# MANDATORY GIT WORKFLOW & COMMIT POLICY

Quy định này bắt buộc áp dụng xuyên suốt Phase 1, Phase 2 và Phase 3, đối với cả Root Agent, Integrator Agent và tất cả Sub-agents.

## 1. Đồng bộ quy định
- Tạo hoặc cập nhật docs/implementation/travel-dss/GIT_WORKFLOW.md.
- Bổ sung tham chiếu đến file này trong AGENT_RULES.md, RESUME_PROTOCOL.md và root AGENTS.md.
- Bảo toàn các quy định và trạng thái hiện có.
- Không thay đổi chiến lược nghiệp vụ hoặc tiêu chí nghiệm thu.

## 2. Branch và ownership
- Kiểm tra git status, HEAD, branch, worktree và các thay đổi hiện có trước khi làm việc.
- Sử dụng một integration branch riêng cho module Travel DSS.
- Khi nhiều agents làm việc song song, sử dụng branch/worktree riêng theo task và phân định ownership.
- Root Agent chịu trách nhiệm quản lý shared contracts, migrations, tích hợp và shared state.
- Không ghi đè, xóa hoặc commit thay đổi không thuộc phạm vi task.

## 3. Commit theo giai đoạn

### Phase 1 đã đóng
- Bắt buộc tạo commit khi hoàn thành mỗi task có thay đổi cần lưu vào Git.
- Không đợi đến cuối phase mới commit toàn bộ.
- Task lớn được chia thành nhiều atomic commits có mục đích rõ ràng.
- Mỗi commit chỉ chứa một thay đổi logic hoặc một nhóm thay đổi phụ thuộc trực tiếp.

### Kiểm tra trước commit ở mọi phase

- Trước khi commit: review diff, chạy kiểm thử phù hợp, kiểm tra acceptance criteria và kiểm tra file staged.
- Không sử dụng git add . một cách thiếu kiểm soát.
- Không tạo empty commit chỉ để báo cáo task không có thay đổi.
- Không bypass hooks hoặc vô hiệu hóa kiểm thử để commit.

### Phase 2 và Phase 3 dùng Milestone-based Commit

Cả hai phase dùng chung `integration/travel-dss-p2-p3`, tạo từ squash commit `2231034b63989ec34df50f8b46a3bc6d16ea9e36` trên `origin/main` sau PR #40. Giữ nhánh P1 `integration/travel-dss` ở `7827be9` và tag `archive/travel-dss/p1-pre-squash`. Workers bắt đầu từ baseline của milestone trên nhánh mới. Sau G2, chờ chủ dự án duyệt chuyển sang P3. Sau cả G2 và G3, chuẩn bị PR từ `integration/travel-dss-p2-p3` vào `main`. Chủ dự án quyết định và thực hiện merge bằng **Create a merge commit** để các SHA milestone vẫn có thể truy ngược từ main. Không dùng **Squash and merge** cho P2 hoặc P3. Tiếp tục P3 trên cùng nhánh sau gate và chỉ đạo tương ứng.

| Phase | Mục tiêu trên nhánh tích hợp | Ví dụ nhóm task theo đầu ra kiểm chứng được |
|---|---|---|
| P2 | 5–7 commit milestone | P2-01–03 nền và evaluator, P2-04 search, P2-09 core DS04, P2-05 Travel, P2-06–10 Trip/Gateway, P2-11 verification, P2-12 G2 handoff |
| P3 | 3–5 commit milestone | P3-01–03 baseline, catalog và engine; P3-04–05 giao dịch và acceptance; P3-06–09 tải, lỗi và recovery; P3-10–12 release và bàn giao |

Một milestone gom các task phụ thuộc nhau và có một kết quả có thể review, kiểm thử và hoàn tác. Ghi task ID chính trong subject, các ID còn lại, lệnh test và evidence trong body hoặc checkpoint. Integrator ghi checkpoint theo tiến độ từng task như trước, gắn các task đã đạt với SHA milestone khi tích hợp. Có thể điều chỉnh ranh giới theo dependency và kết quả kiểm thử; mục tiêu số commit không thay đổi gate hay tiêu chí DONE. Commit chuẩn bị baseline này đứng trước P2. Chỉ bắt đầu implementation khi chủ dự án gửi prompt giao phase.

## 4. Commit convention
Sử dụng Conventional Commits và Task ID chính xác từ phase context.

Format:
type(scope): [TASK-ID] short imperative description

Types: feat, fix, refactor, test, docs, chore, build, ci, perf.

Ví dụ:
feat(dss): [P2-T04] implement nearest-feasible scheduler
fix(trip): [P2-T07] preserve activity times during reorder
test(dss): [P2-T09] cover nested activity overlaps
docs(dss): finalize phase 1 handoff

Các Task ID trên chỉ minh họa format. Phải lấy Task ID thực tế từ context.

Commit message viết bằng tiếng Anh, mô tả chính xác thay đổi. Với thay đổi phức tạp, commit body ghi lý do, phạm vi ảnh hưởng và kiểm thử đã thực hiện.

## 5. Definition of Done
Một task chỉ được đánh dấu DONE khi:
- Implementation và acceptance criteria tương ứng đã hoàn thành.
- Các kiểm thử bắt buộc đã thực sự chạy và đạt.
- Diff được review, không chứa thay đổi ngoài phạm vi.
- Code, test, contract, migration và tài liệu liên quan đã đồng bộ.
- Các commit đã được tích hợp vào integration branch.
- Checkpoint ghi nhận implementation commit SHA, evidence, trạng thái kiểm thử và các artifact liên quan.

Nếu task không cần sửa file Git, phải ghi rõ NO_CHANGES cùng bằng chứng và SHA đã kiểm tra.

Không đánh dấu DONE khi task mới chỉ được commit trên worker branch nhưng chưa tích hợp.

## 6. Checkpoint và interruption
- Cập nhật checkpoint sau mỗi task hoàn thành và mỗi mốc tiến độ quan trọng.
- Nếu task chưa hoàn thành, lưu trạng thái IN_PROGRESS hoặc BLOCKED theo quy ước hiện có.
- Có thể tạo checkpoint commit cho phần dở dang trên worker branch riêng; không coi commit này là implementation đã nghiệm thu.
- Ghi rõ phần đã làm, phần chưa làm, test đã chạy, test thất bại, blockers, branch, HEAD SHA, dirty files và bước tiếp theo.
- Checkpoint phải tham chiếu implementation SHA đã tồn tại; không yêu cầu commit chứa chính SHA của nó.
- Khi resume, kiểm tra Git history, checkpoint, working tree và evidence trước khi tiếp tục.
- Không reset, clean, stash hoặc ghi đè thay đổi hiện có một cách mù quáng.
- Không thực hiện lại task đã DONE nếu bằng chứng vẫn hợp lệ.

## 7. Dataset và artifacts
- Commit scripts, schemas, manifests, checksums, configurations, fixtures nhỏ và báo cáo đã loại bỏ dữ liệu nhạy cảm.
- Không commit secrets, credentials, .env thực, database dumps, raw Parquet/PBF, OSRM graph, cache hoặc artifacts lớn.
- Dataset lưu ngoài Git phải có version, checksum, nguồn và vị trí lưu trữ có thể khôi phục.
- Git commit không đồng nghĩa snapshot dữ liệu hoặc migration đã được áp dụng thành công.

## 8. Kết thúc phase
- Chạy toàn bộ phase gates trên integration candidate.
- Ghi chính xác candidate SHA, kết quả test, dataset version, config và evidence.
- Hoàn thiện handoff và commit phần tài liệu bàn giao.
- Nếu implementation thay đổi sau khi kiểm thử, đánh giá lại và chạy lại các gate bị ảnh hưởng.
- Chỉ đề xuất phase completion khi các gate bắt buộc đạt.
- Tag phase completion chỉ được tạo sau khi người dùng duyệt candidate.
- Không tự chuyển sang phase tiếp theo khi chưa có phê duyệt cần thiết.

## 9. Git safety
- Được tự động tạo local commits trong phạm vi task; không cần hỏi người dùng sau mỗi commit.
- Chỉ push lên development branch khi được ủy quyền.
- Không tự merge vào main, force-push, rewrite shared history, xóa remote branch hoặc phát hành production.
- Phân biệt LOCAL_ONLY và REMOTE_VERIFIED.
- Không tuyên bố đã backup từ xa nếu chưa xác minh remote ref và commit SHA.

## 10. Enforcement
Root Agent phải đưa policy này vào Definition of Done và mọi task delegation cho Sub-agents. Không được bỏ qua vì giới hạn context, thời gian, effort hoặc vì phiên sắp kết thúc.

Áp dụng policy này ngay từ task đầu tiên và duy trì trong cả ba phases.