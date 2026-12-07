# Đối soát bản sao PostgreSQL G1 và nghiệm thu catalog

## Snapshot thực tế

PostgreSQL G1 trên loopback có `travel_db` dung lượng 4.860.229.299 byte tại lần kiểm. Snapshot active là `fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14`. Candidate `bd86c923-b63b-4d2f-89f8-7d350a05b483` có trạng thái complete, version `dss-6a04287359b8-v1` và còn inactive. Sau kiểm tra chỉ đọc, G1 trở về exited(0). Container sao chép chạy với `--network none` và nguồn mount read-only. Nó hoàn tất với exit 0 trước khi khởi động PostgreSQL clone.

| Chỉ tiêu | Base active G1 | Candidate |
|---|---:|---:|
| Tổng POI | 1.218.632 | 1.259.064 |
| POI ngoài sáu mã (province_code có giá trị) | 507.053 | 507.053 |
| POI province_code null | 0 | 0 |
| Source links thuộc phần bảo toàn | 507.869 | 507.869 |

Semantic checksum phần ngoài phạm vi và null khớp ở cả hai snapshot và manifest: `0cc0cbb2ac21c255900114225155eccf4e76b802d929ead0011777ecb3303999`. Số null bằng 0 chỉ mô tả hai snapshot thực ở lần chạy. Các ca synthetic có null được kiểm riêng trong fixture composite.

## Atomic activation trên clone

Target là PostgreSQL `ef2d64a91df46e41c806fa3c5a5b2851da21b32706a629ad9bc6709c9c6313ba`, volume `wolfari-dss-p3-accept-20261206a` và cổng loopback 57828. Lệnh dưới thực hiện strict gate và so sánh current active với base ở cùng transaction trước khi đổi pointer.

```powershell
node scripts/poi/snapshots.mjs activate bd86c923-b63b-4d2f-89f8-7d350a05b483 --intake ../Wolfari-backend/.local/dss/artifacts/data/run-04 --env ../Wolfari-backend/.local/dss/p3-acceptance/clone.env
```

Bắt đầu 2026-12-05 20:45:50 UTC, kết thúc 20:56:42 UTC, exit 0, thời gian CLI 651.745 ms. Các script snapshot, DB, composite-gate và scoped-catalog-gate có SHA-256 giữ nguyên trong lần chạy. Truy vấn riêng sau commit đọc đúng active ID candidate và transition `fa5b7850… → bd86c923… / activate`. Thay đổi pointer chỉ diễn ra trong clone.

## Strict gate trên release candidate

Lần chạy chỉ đọc dùng HEAD `eba6873c9a346efd55eb24563562278710b834fb`, từ 01:09:51 đến 01:20:06 UTC. Việc đối chiếu PostgreSQL với Parquet hoàn tất trên 752.011 canonical và 2.383.635 disposition, gồm 753.374 mapping và 13 source link được giữ từ base. Cả sáu vùng có 0 dòng invalid. CLI trả mã lỗi 1 kèm `Snapshot gate: INCOMPLETE` khi áp cùng strict gate cho snapshot base không mang manifest DSS. [Kết quả kiểm dữ liệu](P3-02-strict-live.json) · [Biên nhận strict](P3-02-strict-gate-receipt.json) · [Biên nhận bảo toàn](P3-02-outside-preservation-receipt.json)

```powershell
node scripts/poi/gates.mjs bd86c923-b63b-4d2f-89f8-7d350a05b483 --strict --intake ../Wolfari-backend/.local/dss/artifacts/data/run-04 --env ../Wolfari-backend/.local/dss/p3-acceptance/clone.env
```

Raw evidence nằm ở `../Wolfari-backend/.local/dss/p3-acceptance/`. Các hash tại lúc lập báo cáo:

| Artifact | SHA-256 |
|---|---|
| activation.json | e46084e0bae35b1392d05aae0e011752f8714bd3653abd10d464188500cef808 |
| active-readback.json | 2da92686406289fae4e696a2cafe47ecf8395d1aa9501c150d95143d3ee23fe5 |
| catalog-inventory.json | b41f0eae3bbd1912cd56e4d491e51ee9d6dd39775e9540692cb8f69604ca206f |
| strict-negative.json | 4d708cd4bd8fb3167e3dd48311f2846537b3de57810a9c4c454fe34de7ace3de |

Khi bàn giao ngày 06/12/2026, OSRM P3 đã dừng lúc 01:15:18 UTC và PostgreSQL clone dừng lúc 01:20:22 UTC, cả hai exit 0. Volume clone vẫn giữ candidate active tại lần kiểm cuối. Kiểm lại container, volume, cổng Docker và pointer sau khi khởi động lại. Named volume, graph và raw receipts có độ bền LOCAL_ONLY.
