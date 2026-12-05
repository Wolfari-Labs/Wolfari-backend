# Bàn giao G2 đã phê duyệt

checkpoint_id: CP-20261205T203354Z-25

Project Owner phê duyệt `G2-20261206` trên candidate `c85c8410fb45165c96785d7031bf40c866b3e60d` ngày 2026-12-06. Bảy milestone P2 trên `integration/travel-dss-p2-p3` đã được push fast-forward. Remote HEAD `c85c8410fb45165c96785d7031bf40c866b3e60d` được kiểm bằng `git ls-remote` trước checkpoint này. G2 có 11 lệnh PASS cùng source `03b234066de6489d9a636f3d588928ff93fae2c133a0cba75256af189f5bfe0c` và dist `0533c7120662c25e3dd7589e8e88f5a64164df519538ae0d6a6e629ededd45ef`. [Gói review](../evidence/P2-G2-review.md) · [Receipts](../evidence/P2-G2-runs.json)

Đọc/hash lại 42 input, 4 Parquet, coverage và manifest; 26 file graph (4.137.607.800 byte), 1.183 file dist và 11 raw gate logs đều khớp. PostgreSQL G1 container exited, volume `wolfari-dss-p1-postgres-data` còn; OSRM image `sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124` còn. Chưa mở DB để truy vấn lại trong handoff này. Raw data, graph, DB volume, dist và logs vẫn LOCAL_ONLY. Graph exact-build recipe và backup off-host chưa được xác minh. Dữ liệu nằm trong checkout gốc `Wolfari-backend/.local/`, runtime build và raw logs ở worktree P2/P3 `.local/`. Manifest, checksums, scripts và runbook đã nằm trong Git. [P1 data runbook](../evidence/P1-DATA-RUNBOOK.md) · [Graph manifest](../evidence/P1-07-graph.sha256) · [G1 mapping](checkpoints/CP-20261205T145817Z-10.md)

P3 dùng cùng nhánh với mục tiêu 3–5 milestone commits. P3-01..12 và G3 đang NOT_RUN. Bắt đầu P3 sau prompt chính thức của chủ dự án. Khi tiếp nhận Phase 3, đối chiếu remote SHA, upstream tracking và checkpoint hiện tại.
