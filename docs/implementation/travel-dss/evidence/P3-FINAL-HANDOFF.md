# G3 approval và bàn giao cuối

Ngày 06/12/2026 (Asia/Saigon), Project Owner phê duyệt nghiệm thu implementation và chuẩn bị tích hợp source qua yêu cầu **G3 APPROVAL & FINAL HANDOFF**. Đã kiểm lại bảy gate, 37 phép đối chiếu hash trên 33 đường dẫn evidence/input và checkpoint. Kết luận **implementation APPROVED**, phase **ACCEPTED** theo APR-G3-20261206. [Manifest giữ nguyên](P3-release/manifest.json) · [Biên nhận approval](P3-FINAL-APPROVAL.json)

## Phạm vi quyết định

| Phạm vi | Trạng thái |
|---|---|
| G3 implementation | APPROVED trên candidate `3bba56e627902b9897bb0e6cc7b9a649d90bf8d4`, bàn giao `0c6bce08cf252fc0e0dc86f929ebefe5302906fa` |
| Chuẩn bị source/PR | Hoàn tất kỹ thuật; một commit approval/handoff được Project Owner ủy quyền push |
| Merge PR #41 | Project Owner thực hiện merge thông thường trên GitHub. GitHub đang yêu cầu 1 review phê duyệt, hiện 0/1 |
| Production deployment | Chưa có approval cho target/action; NOT_RUN |
| Production snapshot activation | Chưa có approval; NOT_RUN |

PR [#41](https://github.com/Wolfari-Labs/Wolfari-backend/pull/41) đang mở, `mergeable=true`, `mergeable_state=blocked` ở HEAD bàn giao trước approval. Có một review COMMENTED của bot. Nhánh `main` và ruleset yêu cầu một review APPROVED. Required status contexts cấu hình hiện tại là 0; toàn bộ 14 job trên mỗi sự kiện push/pull_request đều đã PASS. CI của commit approval sẽ được xác minh sau push. **Chưa ghi FINAL_READY_FOR_MERGE trong khi required review còn thiếu.**

## Candidate và evidence

| Input | SHA-256 hoặc revision |
|---|---|
| Candidate | `3bba56e627902b9897bb0e6cc7b9a649d90bf8d4` |
| HEAD bàn giao được duyệt | `0c6bce08cf252fc0e0dc86f929ebefe5302906fa` |
| Source, 970 file | `382f56a77364f58af86df71419ab1b1cc108f3c6e409d553ff9f21154a437316` |
| Dist, 1.186 file | `243e4c6c514f66e8e4a40c329e4b80bb62aa9a7ea6f290ae7166602719f46895` |
| Release manifest | `a08ad23f96ce9b02d7779da8c0180581117f263f6a687b0afba77f7407d9e973` |
| Data manifest | `631e6251a7625d84a7a376cfa54033b5c4a4714234ca276a0f04c8dca0099a6a` |
| Graph | `376b39165c6e937364f238444dcc3b07a7ebe270ff88318aacc719f2d49150a1` |

Tập delta từ candidate đến HEAD bàn giao chỉ thuộc state/evidence. Lệnh `corepack pnpm dss:release:check --manifest docs/implementation/travel-dss/evidence/P3-release/manifest.json` chạy lại exit 0, PASS DATA/ENGINE/TX/RUNTIME/LOAD/OPS/RELEASE. [Chi tiết bảy gate](P3-G3-review.md) · [Dữ liệu](P3-02-database.md) · [Sáu vùng](P3-05-live-note.md)

## Hạn chế và tiêu chí G3

| Hạn chế thực tế | Đối chiếu điều kiện nghiệm thu | Kết luận |
|---|---|---|
| Query Hà Nội bán kính 4 km lần đầu gặp statement timeout 5 giây | Master §17.4 yêu cầu đo catalog riêng với solver, warm/cold và overload. Không có SLO catalog bắt buộc zero-timeout. Hai lần chạy lại cùng workload và timeout đạt sáu vùng; lỗi cold giữ trong evidence và giới hạn sức tải | G3 implementation đạt; rủi ro cold search được giữ |
| Hours có nguồn ở 4.308/752.011 POI | Master §17.1/17.3 và phase §7 cho phép hours thiếu khi evidence/status và kết quả conditional đúng. 12 lượt live đều INDETERMINATE với duration POLICY_ESTIMATE | G3 đạt; hours chưa đầy đủ |
| Graph và PostgreSQL volume LOCAL_ONLY | Resume Protocol §9 yêu cầu ghi đúng durability và quyền lưu từ xa. Các thử migrate/CAS/rollback và phục hồi 26 file graph trên máy có receipt | G3 implementation đạt; vẫn LOCAL_ONLY |
| Phục hồi off-host chưa xác minh | Gate yêu cầu rehearsal code/data/graph. Không có target off-host được cấp hoặc điều kiện bắt buộc phục hồi ngoài máy cho scope implementation hiện tại | Giới hạn được giữ; NOT_VERIFIED |
| Chưa deploy/cài timer production | PHASE_GATES §5 cho phép release candidate hoàn tất khi chưa có target deploy | Production NOT_RUN |

Không phát hiện subgate G3 bắt buộc còn FAIL/NOT_RUN sau revalidation trong scope implementation đã giao. Phê duyệt implementation không tạo approval triển khai production. [Recovery](P3-release/recovery.json) · [Vận hành](../design/OPERATIONS_RUNBOOK.md)

## Lịch sử tích hợp

Trước commit approval, PR có 14 commit. Sau một commit approval/handoff sẽ có **15 commit** trên nhánh đi vào main qua PR #41. Breakdown gồm một commit chuẩn bị nhánh, tám commit P2, năm commit implementation/handoff P3 và một commit approval P3. GitHub tạo thêm một merge commit khi Project Owner chọn Create a merge commit, nên main tăng tổng cộng **16 commit** so với base hiện tại `2231034b63989ec34df50f8b46a3bc6d16ea9e36`. Tất cả SHA cũ được giữ trong ancestry. [Danh sách 14 SHA đã đối chiếu với API](P3-FINAL-APPROVAL.json)

## Tiếp tục sau bàn giao

Checkpoint `CP-20261206T155042Z-33` được xuất bản bằng writer lock, expected parent `CP-20261206T143802Z-32` và STATUS ghi cuối. Git source/evidence đã tới remote `0c6bce08cf252fc0e0dc86f929ebefe5302906fa`; commit approval phải được push fast-forward và kiểm remote HEAD, 15 commits PR, CI cả push lẫn pull_request ở đúng revision mới. Biên nhận cuối lưu local `.local/dss/artifacts/g3-approval/final.json`. Nếu phiên ngắt sau commit, đọc HEAD, remote và CI trước khi retry. Giữ một commit cho toàn bộ cập nhật này.

Project Owner cần hoàn tất review trên GitHub theo branch protection rồi trực tiếp merge thông thường. Giữ graph/volume và các receipt hiện có; không chạy lại ingest, Apply hoặc activation để phục vụ approval này.
