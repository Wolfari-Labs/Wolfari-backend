# Phase review template

## Package identity

- phase / review_id / candidate_sha / input hashes:
- phase_state đề nghị READY_FOR_REVIEW:
- checkpoint_id và path:
- owner/reviewer:

## Đã hoàn thành

Mô tả behavior chạy được, files/contracts/schema/data đã thay đổi và lý do. Tách kế hoạch khỏi kết quả đã quan sát.

## Gate matrix

| Gate/case | Result | Evidence refs | Hạn chế/ảnh hưởng |
|---|---|---|---|
| Điền gate thật | NOT_RUN đến khi có evidence | — | — |

## Regression và dữ liệu

Những behavior cũ được giữ; dataset/source/graph revision; bảng sáu vùng khi liên quan; missing/conditional/stale; ngoài scope/null preservation; commands đã chạy và chưa chạy.

## Điều cần chủ dự án quyết định

Package cụ thể được đề nghị duyệt; ngoại lệ và impact nếu có; phạm vi quyền cần thêm nếu bị chặn. Không hỏi lại các lựa chọn routine đã được chốt. Chỉ ghi ACCEPTED sau căn cứ chỉ đạo thật.

## Handoff

Artifacts/locators/checksums; frozen decisions/contracts; open blockers; invalidation; next safe action; rollback/reversal. Báo riêng chưa triển khai production nếu mới là candidate.
