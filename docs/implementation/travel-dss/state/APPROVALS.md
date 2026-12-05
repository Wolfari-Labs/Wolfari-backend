# Ủy quyền và duyệt package

checkpoint_id: CP-20261205T201729Z-24

| ID | Chủ thể / căn cứ | Được chấp thuận | Chưa được cấp bởi entry này |
|---|---|---|---|
| APR-STRATEGY-001 | Chủ dự án, chỉ đạo trong cuộc trao đổi tạo pack | Hướng sản phẩm master, toàn sáu vùng, agents thực hiện/người dùng duyệt; soạn ba context/prompts | Không xác nhận implementation/tests đã xong; không phải production credential/target hay lệnh deploy |

## Khi phase được giao

Agent ghi actual request/session reference, phase/task scope và local work được giao. Không phải hỏi lại các local edits, test fixtures hoặc commands cách ly nằm trong phạm vi. Local branch/worktree/commits phục vụ task được thực hiện theo AGENT_RULES, trừ khi người dùng có hạn chế khác.

## Khi chủ dự án duyệt

Ghi package/review ID, candidate SHA/diff/config/data/graph hashes, target nếu có, hành động được phép, thời điểm, căn cứ chỉ đạo thực tế và giới hạn. Không chép một câu “APPROVED” từ template làm bằng chứng.

Giao prompt phase tiếp theo sau một package gate PASS không đổi có thể đồng thời là chấp thuận chuyển pha; ghi rõ liên kết, không xin lại. Approval deployment cần khớp target+candidate+actions; code/data đổi có ảnh hưởng thì phải đánh giá lại phạm vi approval, không tự chuyển approval cũ sang candidate khác.

Hiện chưa có package G1/G2/G3 được duyệt, chưa có remote publish/merge/deploy/production activation được ghi trong pack.

P1 session 2026-12-05, user attachments 9e5d9e53 and d381fe87: local P1 code, isolated data, validation, worktrees and local task commits authorized. Review G1 pending.

Renewed P1 local scope in attachments b64884ca and 0cd0546f, exact match to prior prompts.

G1-20261205 prepared for review on df7b3e4. Local P1 scope renewed by 41359257 and 9d9661db then user continuation. Package approval PENDING. No tag, publication or P2 authorization recorded.

BASELINE-P2-P3 | Chủ dự án xác nhận đã squash và merge P1 vào main qua PR #40, giao tạo/push nhánh P2/P3 cùng tài liệu quy trình. Implementation P2 chờ prompt chính thức. Quyền deploy chưa được cấp.

P2-START | Project Owner assigned local Phase 2 under attachments 744d657a and 7be3318b. G3 requires subsequent approval.

G2-20261206 | READY_FOR_REVIEW, chờ Project Owner duyệt. G3 chưa được giao.
