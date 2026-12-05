# Bàn giao trước Phase 2

checkpoint_id: CP-20261205T145817Z-10

Nhánh `integration/travel-dss-p2-p3` đã được tạo từ `origin/main` tại `2231034b63989ec34df50f8b46a3bc6d16ea9e36`. GitHub xác nhận branch mới tại baseline trước commit chuẩn bị này. Upstream là `origin/integration/travel-dss-p2-p3`. Checkout gốc và 6 worktree P1 vẫn nằm ở vị trí cũ. G1 PASS trên candidate `df7b3e4b74fc2f33795719923f823ccff8a882be`. PR #40 đưa tip `7827be9bfdf663d62b47dc1bf86f625b72db5ea4` vào main bằng squash. Hai tree cuối đều là `fd975d7ab456fbf17128a43ccd0edbadcff11170`. Annotated tag `archive/travel-dss/p1-pre-squash` có object `1602329317d837bb96cc7e1855d95a7212c98da6` và trỏ về tip P1. Lịch sử gốc, 9 checkpoint, evidence và approvals P1 vẫn có trong archive.

Tài nguyên ngoài Git nằm tại checkout P1 trên máy này. Từ worktree mới, lấy đường dẫn bằng PowerShell:

```powershell
$p1Root = Split-Path -Parent (git rev-parse --path-format=absolute --git-common-dir)
$intake = Join-Path $p1Root '.local/dss/artifacts/data/run-04'
$inputs = Join-Path $p1Root '.local/dss/artifacts/data/inputs'
$graph = Join-Path $p1Root '.local/osrm'
$pgEnv = Join-Path $p1Root '.local/dss/pg17/connections.env'
```

| Phần kiểm | Biên nhận khi chuẩn bị baseline |
|---|---|
| Dữ liệu đầu vào | Đọc và đối chiếu SHA-256 của 42 input đã pin, gồm 34 polygon, raw Overture và PBF. Manifest run-04 `631e6251a7625d84a7a376cfa54033b5c4a4714234ca276a0f04c8dca0099a6a`, 4 Parquet đầu ra và coverage.json khớp G1. Receipt nguồn chính thức và receipt OSRM lần kiểm trước còn đọc được. |
| Runtime đã build | 1.123 file dist trong `.local/dss/reg-final` có fingerprint `23a50fff00d41bc663853f6030d25079ff90ad5a72965f9ec8c31ea042cc0c23`; 18 log kiểm chứng khớp SHA. Node v24.19.0, pnpm 10.34.5. Dependency và dist của checkout mới được cài/build riêng khi nhận prompt. |
| PostgreSQL cách ly | Đã mở tạm `wolfari-dss-p1-postgres` trên `127.0.0.1:35432`, dùng transaction chỉ đọc, sau đó đưa về `exited` như lúc đầu. Travel và Trip đều V008. Base `fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14` active, candidate `bd86c923-b63b-4d2f-89f8-7d350a05b483` complete/inactive. Volume dữ liệu còn tại máy. |
| Routing | 26 file của graph DRIVING, 4.137.607.800 byte, khớp danh sách SHA-256 trong evidence P1-07. Docker có image OSRM v5.27.1 `sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124`. Provider đang dừng; không chạy lại route smoke. WALKING/CYCLING vẫn chưa có profile đã xác nhận. |

Các file lớn, DB volume và bản build có độ bền LOCAL_ONLY. GitHub lưu source, mapping, manifest, checkpoint và báo cáo.

Mở worktree `Wolfari-backend-dss-p2-p3` khi chủ dự án gửi prompt P2. P2 và P3 cùng dùng nhánh này. P2 có mục tiêu 5–7 commit milestone, P3 có mục tiêu 3–5. Giữ từng SHA khi merge. Các task P2/P3 hiện vẫn TODO.

[Gói G1](../evidence/P1-G1-review.md) · [Quy trình Git](../GIT_WORKFLOW.md)
