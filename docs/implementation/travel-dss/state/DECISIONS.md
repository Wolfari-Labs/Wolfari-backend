# Nhật ký quyết định

checkpoint_id: CP-20261206T155042Z-33

| ID | Quyết định | Căn cứ / owner | Phạm vi |
|---|---|---|---|
| DEC-PACK-001 | Giữ nguyên MASTER_STRATEGY 1.0 và triển khai ba phase trong pack | Người dùng chấp thuận chiến lược và yêu cầu kế hoạch thực thi | Module FR-DS02/FR-DS04 |
| DEC-PACK-002 | Sáu mã 01/22/31/46/48/79; full eligible catalog; không pilot; giữ ngoài scope | Master và chỉ đạo người dùng | Data/runtime scope |
| DEC-PACK-003 | High mặc định; Extra High chỉ cho task cụ thể khi cần | Lựa chọn người dùng | Cách thực hiện, không đổi semantics |
| DEC-PACK-004 | Canonical docs tại docs/implementation/travel-dss; root hook nhỏ | `.gitignore` baseline ignore docs/agents | Placement/context |
| DEC-PACK-005 | State/checkpoint/evidence trong repo, không dựa vào chat memory | Yêu cầu tiếp tục sau interruption | Execution |

## Mẫu entry mới

ID; timestamp; question/counterexample; options thực sự cân nhắc; quyết định; rationale; source/test evidence; owner; approval reference nếu cần; affected files/contracts/tests; invalidated evidence; supersedes nếu có.

Không sửa lịch sử để giả một quyết định đã được chấp thuận từ trước. Correction ghi entry mới. Quyết định routine giữ nguyên master do integrator chốt; thay behavior/contract đã duyệt phải có scope và chấp thuận thực tương ứng.

DEC-P1-01 | Use separate local worker branches off ac3d566; shared contracts, schema, activation and state owned by integrator. Existing demo/trial DB containers are outside the mutation target.

DEC-P1-02 | Use isolated PostgreSQL loopback 35432. Verification worker owns composite loading only; integrator owns migrations/strict activation.

DEC-GIT-P2-P3 | Chủ dự án chọn nhánh mới cho cả P2/P3, giữ nhánh và tag P1, milestone 5–7 và 3–5 commit, merge bảo toàn lịch sử. Xem [Git Workflow](../GIT_WORKFLOW.md).

Milestones M1=P2-01..03, M2=P2-04, M3=P2-09 core, M4=P2-05 and DS04 Travel, M5=P2-06..08/09 Trip/P2-10, M6=P2-11..12. P3 uses the existing four groups in GIT_WORKFLOW.md.

P2-VERIFY: M6 chứa verifier, regression và các sửa lỗi có test. M7 lưu báo cáo G2 và bàn giao sau khi kiểm candidate M6. Tổng 7 milestone trong ngân sách.

M7 gồm sửa tương thích Gateway và lỗi TTL phát hiện ở E2-19, assertions, review và handoff. 7 milestone P2. Bằng chứng được ghim bằng Git tree và SHA-256 của diff.

DEC-G2-HANDOFF-001 | 2026-12-06 | Project Owner chấp thuận G2 trên `c85c8410fb45165c96785d7031bf40c866b3e60d` và chỉ đạo giữ nhánh P2/P3, dùng milestone policy 3–5 commits cho P3 sau prompt. Bảy milestone P2 đã được push và kiểm remote trước khi ghi checkpoint. Commit approval/handoff do chủ dự án yêu cầu đứng sau 7 milestone, nên tổng từ baseline P2 sẽ là 8 commit. Không thay đổi Master Strategy hoặc G3 gate.

CP-20261206T155042Z-33 | APR-G3-20261206 | Project Owner, 2026-12-06, yêu cầu G3 APPROVAL & FINAL HANDOFF. APPROVED phạm vi G3 implementation và chuẩn bị source main cho candidate `3bba56e627902b9897bb0e6cc7b9a649d90bf8d4`, HEAD bàn giao `0c6bce08cf252fc0e0dc86f929ebefe5302906fa`. Release manifest `a08ad23f96ce9b02d7779da8c0180581117f263f6a687b0afba77f7407d9e973`, source `382f56a77364f58af86df71419ab1b1cc108f3c6e409d553ff9f21154a437316`, dist `243e4c6c514f66e8e4a40c329e4b80bb62aa9a7ea6f290ae7166602719f46895`. 7/7 gate được revalidate. Cho phép tối đa một commit approval/final handoff và push fast-forward integration/travel-dss-p2-p3. Merge do Project Owner thực hiện trực tiếp trên GitHub; required review hiện 0/1, mergeable=true nhưng blocked. Production deployment/snapshot activation approval NONE. Hours thiếu, cold timeout Hà Nội, graph/volume LOCAL_ONLY và off-host recovery NOT_VERIFIED đã đối chiếu yêu cầu trong [bàn giao](../evidence/P3-FINAL-HANDOFF.md).
