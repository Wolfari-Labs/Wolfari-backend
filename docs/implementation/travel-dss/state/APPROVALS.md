# Ủy quyền và duyệt package

checkpoint_id: CP-20261206T155042Z-33

| ID | Chủ thể / căn cứ | Được chấp thuận | Chưa được cấp bởi entry này |
|---|---|---|---|
| APR-STRATEGY-001 | Chủ dự án, chỉ đạo trong cuộc trao đổi tạo pack | Hướng sản phẩm master, toàn sáu vùng, agents thực hiện/người dùng duyệt; soạn ba context/prompts | Không xác nhận implementation/tests đã xong; không phải production credential/target hay lệnh deploy |

## Khi phase được giao

Agent ghi actual request/session reference, phase/task scope và local work được giao. Không phải hỏi lại các local edits, test fixtures hoặc commands cách ly nằm trong phạm vi. Local branch/worktree/commits phục vụ task được thực hiện theo AGENT_RULES, trừ khi người dùng có hạn chế khác.

## Khi chủ dự án duyệt

Ghi package/review ID, candidate SHA/diff/config/data/graph hashes, target nếu có, hành động được phép, thời điểm, căn cứ chỉ đạo thực tế và giới hạn. Không chép một câu “APPROVED” từ template làm bằng chứng.

Giao prompt phase tiếp theo sau một package gate PASS không đổi có thể đồng thời là chấp thuận chuyển pha; ghi rõ liên kết, không xin lại. Approval deployment cần khớp target+candidate+actions; code/data đổi có ảnh hưởng thì phải đánh giá lại phạm vi approval, không tự chuyển approval cũ sang candidate khác.

Trước quyết định APR-G2-20261206, chưa có package G1/G2/G3 được duyệt trong pack. G1 sau đó đã squash và merge vào main qua PR #40; G2 được chủ dự án phê duyệt theo entry bên dưới.

P1 session 2026-12-05, user attachments 9e5d9e53 and d381fe87: local P1 code, isolated data, validation, worktrees and local task commits authorized. Review G1 pending.

Renewed P1 local scope in attachments b64884ca and 0cd0546f, exact match to prior prompts.

G1-20261205 prepared for review on df7b3e4. Local P1 scope renewed by 41359257 and 9d9661db then user continuation. Package approval PENDING. No tag, publication or P2 authorization recorded.

BASELINE-P2-P3 | Chủ dự án xác nhận đã squash và merge P1 vào main qua PR #40, giao tạo/push nhánh P2/P3 cùng tài liệu quy trình. Implementation P2 chờ prompt chính thức. Quyền deploy chưa được cấp.

P2-START | Project Owner assigned local Phase 2 under attachments 744d657a and 7be3318b. G3 requires subsequent approval.

G2-20261206 | READY_FOR_REVIEW, chờ Project Owner duyệt. G3 chưa được giao.

APR-G2-20261206 | 2026-12-06, Project Owner trong yêu cầu PHASE 2 APPROVAL & HANDOFF: phê duyệt package G2-20261206 cho candidate `c85c8410fb45165c96785d7031bf40c866b3e60d` trên `integration/travel-dss-p2-p3`. Tree runtime đã kiểm `1440196487710deee0741bfeed5a4935a3fce84e`, source SHA-256 `03b234066de6489d9a636f3d588928ff93fae2c133a0cba75256af189f5bfe0c`, dist SHA-256 `0533c7120662c25e3dd7589e8e88f5a64164df519538ae0d6a6e629ededd45ef`, report SHA-256 `0afb6b58db53193b01489c42375d8f677ecd30c3a75be2244f41237725321617`, receipts SHA-256 `9daa3bd355ecd0aebc0fbe589386a3de0893ce5420e022d19ae0e161b31a8356`. Dữ liệu G1 manifest SHA-256 `631e6251a7625d84a7a376cfa54033b5c4a4714234ca276a0f04c8dca0099a6a`, graph revision `376b39165c6e937364f238444dcc3b07a7ebe270ff88318aacc719f2d49150a1`. 11 lệnh gate PASS. Cho phép ghi approval/handoff trong một commit và push fast-forward nhánh tích hợp. Phase 3 tiếp tục trên cùng nhánh, mục tiêu 3–5 milestone commits và chờ prompt chính thức trước khi triển khai. Không cấp quyền merge main, squash/rewrite, deploy hay production activation.

P3-START | 2026-12-06 | Owner attachment 66bf3d4d authorizes Phase 3 local isolated implementation/tests, milestone commits and pushes on integration/travel-dss-p2-p3, final PR after G3 PASS. Production and main merge require separate authority.

APR-G3-20261206 | Project Owner, 2026-12-06, yêu cầu G3 APPROVAL & FINAL HANDOFF. APPROVED phạm vi G3 implementation và chuẩn bị source main cho candidate `3bba56e627902b9897bb0e6cc7b9a649d90bf8d4`, HEAD bàn giao `0c6bce08cf252fc0e0dc86f929ebefe5302906fa`. Release manifest `a08ad23f96ce9b02d7779da8c0180581117f263f6a687b0afba77f7407d9e973`, source `382f56a77364f58af86df71419ab1b1cc108f3c6e409d553ff9f21154a437316`, dist `243e4c6c514f66e8e4a40c329e4b80bb62aa9a7ea6f290ae7166602719f46895`. 7/7 gate được revalidate. Cho phép tối đa một commit approval/final handoff và push fast-forward integration/travel-dss-p2-p3. Merge do Project Owner thực hiện trực tiếp trên GitHub; required review hiện 0/1, mergeable=true nhưng blocked. Production deployment/snapshot activation approval NONE. Hours thiếu, cold timeout Hà Nội, graph/volume LOCAL_ONLY và off-host recovery NOT_VERIFIED đã đối chiếu yêu cầu trong [bàn giao](../evidence/P3-FINAL-HANDOFF.md).
