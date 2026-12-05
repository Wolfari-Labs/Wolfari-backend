# Bàn giao Travel DSS

checkpoint_id: CP-20261205T102754Z-09

G1 kỹ thuật PASS trên candidate df7b3e4b74fc2f33795719923f823ccff8a882be, tree 250c21d671141c5d8dd16d5da0021c8c82225dde. Báo cáo đã commit ở d12d5de455a8d2f82189b11e18a49049331abd29: docs/implementation/travel-dss/evidence/P1-G1-review.md, docs/implementation/travel-dss/evidence/P1-G1-local-runs.json, docs/implementation/travel-dss/evidence/P1-09-final-regression.md. Checkpoint ở state/checkpoints dùng cùng basename như checkpoint_id phía trên. Dữ liệu, source và graph LOCAL_ONLY. PostgreSQL 17 cách ly giữ candidate bd86c923-b63b-4d2f-89f8-7d350a05b483 complete/inactive, active base fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14. Chờ chủ dự án duyệt package. Các task P1-01 đến P1-10 đã hoàn tất.

Sau khi chủ dự án duyệt G1 và giao P2, bắt đầu P2-01 bằng đối chiếu candidate SHA, hai snapshot ID, manifest và graph theo gói duyệt. Nếu input đổi, đánh dấu revalidation_required và chạy lại phần bị ảnh hưởng. Trong lúc chờ duyệt, giữ candidate inactive.

[G?i duy?t G1](../evidence/P1-G1-review.md) ? [Bi?n nh?n](../evidence/P1-G1-local-runs.json) ? [Regression](../evidence/P1-09-final-regression.md)
