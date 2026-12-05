# Wolfari Travel DSS · G1

**G1 PASS · P1 READY_FOR_REVIEW · 05/12/2026.** Gói chờ chủ dự án duyệt để chuyển sang P2. Strict gate trên checkout cách ly hoàn tất lúc 17:26:28 (Asia/Saigon), sau 308 giây. SHA-256 nguồn và dist ở đầu/cuối từng khớp nhau. Lần đọc pointer lúc 17:26:36 xác nhận candidate vẫn inactive.

Candidate code `df7b3e4b74fc2f33795719923f823ccff8a882be` trên `integration/travel-dss`. Phạm vi diff được xác định bằng `git diff 06c3248104b46c04bc411cb039a0d062f19051b0..df7b3e4b74fc2f33795719923f823ccff8a882be`. Git và artifacts có trạng thái `LOCAL_ONLY`. Quyền của phiên bao gồm kiểm thử DB cách ly và commit local.

| Gate trên candidate | Kết quả | Bằng chứng |
|---|---|---|
| Build và lint workspace | PASS | [Command, fingerprint và hash log](P1-G1-local-runs.json) |
| Unit toàn workspace | 2.783/2.783, 216 file PASS | [Biên nhận Vitest](P1-G1-local-runs.json) |
| Contract | Lint, generation check, 97 test contract, 6 test REST, 165 mục inventory PASS | [Biên nhận contract](P1-G1-local-runs.json) |
| DSS foundation | Type-check consumer, 20 Node test, 24 Vitest PASS | [Biên nhận DSS](P1-G1-local-runs.json) |
| Schema, DB, Trip | 41/41 nhóm DB và 53/53 nhóm Trip PASS trên checkout cách ly của đúng SHA | [Regression cuối](P1-09-final-regression.md) |
| Facts và scope | 7 bước propagation, 18/18 truy vấn tỉnh PASS trên candidate inactive | [Biên nhận PostgreSQL](P1-G1-local-runs.json) |
| Intake, strict, CAS/rollback | Đối chiếu đủ 752.011 POI và 2.383.635 disposition. Fixture chặn sửa facts, cờ xác minh, source ID, timestamp và publish trên base cũ | [Biên nhận strict và CAS](P1-G1-local-runs.json) |
| Self-host DRIVING | Sáu vùng PASS. WALKING/CYCLING trả trạng thái chưa cấu hình | [Bằng chứng route](P1-07-occurrence-cap.md) |

Số test giữa các bộ có thể trùng nhau. Các lần strict, scoped search và propagation chỉ dùng DB cách ly. CI remote và deployment chưa chạy trong gói G1.

## Candidate dữ liệu

Candidate `bd86c923-b63b-4d2f-89f8-7d350a05b483` có version `dss-6a04287359b8-v1`. PostgreSQL 17 cách ly giữ base `fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14` ở trạng thái active. Candidate có 1.259.064 POI, trong đó 752.011 POI thuộc sáu tỉnh/thành. Toàn bộ 711.579 khóa đã có trong sáu vùng được giữ lại và có 40.432 khóa mới. Ngoài phạm vi, 507.053 POI và 507.869 liên kết nguồn giữ cùng semantic SHA-256 `0cc0cbb2ac21c255900114225155eccf4e76b802d929ead0011777ecb3303999`. Base thực có 0 POI null-region và 0 media. Fixture PostgreSQL riêng kiểm tra null-region và media với dữ liệu khác rỗng. [Đối soát cơ sở dữ liệu](composite-candidate.md)

| Địa bàn | POI trong candidate | POI có giờ truy cập được nguồn hỗ trợ |
|---|---:|---:|
| 01 Hà Nội | 247.807 | 1.381 |
| 22 Quảng Ninh | 19.753 | 38 |
| 31 Hải Phòng | 43.325 | 122 |
| 46 Huế | 20.166 | 245 |
| 48 Đà Nẵng | 75.109 | 767 |
| 79 Hồ Chí Minh | 345.851 | 1.755 |
| **Tổng** | **752.011** | **4.308** |

Intake đã đối soát 2.288.379 bản ghi Overture, 95.207 đối tượng OSM đủ điều kiện và 49 bản ghi Golden. Tổng cộng 2.383.635 bản ghi có disposition. Tám lần truy cập nguồn chính thức cho 0 cập nhật giờ đủ điều kiện. Giờ truy cập trong bảng đến từ OSM. Bốn POI đóng cửa vĩnh viễn được ẩn khỏi discovery, và 9.955 POI có cờ tọa độ trùng cụm. P2 cần giữ status, provenance, uncertainty và thời điểm fetch còn thiếu. [Số liệu theo nguồn](P1-DATA-RESULTS.md) · [Overlay và scoped search](P1-05-08-overlay-search.md)

## Đầu vào đã pin

| Thành phần | Revision hoặc vị trí |
|---|---|
| Source release | Overture `2026-10-21.0`, OSM PBF `2026-11-21`, 34 polygon `8b78ba5118715e1fa81769286724db79346abf52` |
| Intake | `.local/dss/artifacts/data/run-04`, revision `6a04287359b8203b162b708c176df7ee30e4935c2b5c2ebc9db2ca5684071296` |
| Manifest | SHA-256 `631e6251a7625d84a7a376cfa54033b5c4a4714234ca276a0f04c8dca0099a6a`; [manifest trong Git](P1-DATA-MANIFEST.json) |
| OSRM | Vietnam MLD `376b39165c6e937364f238444dcc3b07a7ebe270ff88318aacc719f2d49150a1`, profile `osrm-5.27.1-mld-driving-376b3916`. WALKING và CYCLING chưa có graph/profile riêng đã xác nhận. [Capabilities](../design/PROVIDER_CAPABILITIES.md) |
| Trip V008 | SHA-256 `78e8b61b44f4388a62eeaf5244e013527729e9dc76531a5525b31b79e7b753c9` |
| Travel V007 / V008 | SHA-256 `9439a846a433ce2dca083991fd5f7a36c0a61d6441d16cf2746f028cb3afa708` / `b9c7ccdb08cd2e5fe0d451117c4ce0bb503ff5b87183de3d8fbe88ee9e609161` |
| Domain và wire | [Contract freeze](../design/CONTRACT_FREEZE.md), [planning facts](../design/DATA_MODEL.md), `dss-facts-v1`, `dss-duration-v1`, `dss-policy-v1`. Handler dedicated DS02/DS04 thuộc P2. |

## Kiểm chứng riêng cho P1

- Hai service đã đọc lại bản ghi legacy qua migrations V001–V008 và kiểm retry idempotent trên PostgreSQL cổng 35432. `node --env-file=.local/dss/pg17/connections.env scripts/dss/verify-upgrade.mjs` trả 0 ngày 05/12/2026. Log SHA-256 `77e2a3f1ff87ffe9c87cb83e5cd7027d46fbedec46b7255b2ea9653ad0152f7f`.
- 18/18 truy vấn text, bbox và nearby trên candidate trả kết quả đúng tỉnh. Một lượt ghi chọn địa điểm dùng dữ liệu thật của candidate và Trip fixture trong transaction đã rollback. Các bước Places, Gateway projection, token, SelectedLocation, Plan read và trusted snapshot chạy trong process qua service thực. Consumer sau biên snapshot là test double. Giá trị `fetched_at` của POI OSM giữ null. [Runner propagation](../../../../scripts/dss/verify-selection.mjs)
- `node scripts/ci-contract-breaking.mjs 06c3248104b46c04bc411cb039a0d062f19051b0` trả 0. `ALL` tiếp tục dùng packing và dress code. Apply nhận `expected_plan_version`, `item_ids` và header `Idempotency-Key`.
- Bản ghi loader cho thấy các lần ngắt khi đang nạp dispositions. Worker tiếp tục trên cùng UUID từ các offset đã commit. Fixture riêng kiểm race hai candidate cùng base, chặn publish snapshot loading và rollback có current-ID guard. [Bằng chứng resume và rollback](composite-baseline.md)
- Adapter phân biệt số occurrence với số routing node. 500 occurrence có thể dùng chung node. Mỗi ngày được phép tối đa 100 node phân biệt. Lần chạy OSRM self-host sau bản sửa dùng 12 POI thật trên sáu vùng. Các chiều đi/về, khoảng cách và snap khớp lần chạy trước. Có 12 HTTP table call khi cache lạnh và 6 lần đọc trúng PostgreSQL cache. [Kết quả self-host sau sửa](P1-07-occurrence-cap.md)

## Khôi phục và hoàn tác

Dùng `corepack pnpm poi:snapshots --env .local/dss/pg17/travel.env` để đối chiếu pointer và trạng thái trước khi chạy tiếp. Đọc strict gate bằng `node scripts/poi/gates.mjs dss-6a04287359b8-v1 --strict --intake .local/dss/artifacts/data/run-04 --env .local/dss/pg17/travel.env`. Nếu một loader bị ngắt, xác minh input hashes, writer và offset đã commit trước khi tiếp tục cùng `--intake` và `--version`. Với một lần activation đã được phép, rollback dùng `corepack pnpm poi:activate <previous-version> --rollback-from <current-id> --env <isolated-travel-env>` cùng intake tương ứng khi target là composite. Với candidate bàn giao ở trạng thái inactive, base vẫn phục vụ.

Mọi artifact lớn ở máy local. Khi resume, đối chiếu active/base ID và manifest trước, rồi dùng receipt của cùng version. Các đường dẫn phục hồi dữ liệu, graph và lệnh kiểm được lưu trong [runbook intake](P1-DATA-RUNBOOK.md), [runbook graph](P1-07-provider.md) và [registry lệnh](../COMMANDS.md). Thay đổi active base cần đánh giá lại preservation và CAS. P2-01 bắt đầu bằng đối chiếu lại SHA, candidate và quyền chuyển phase được ghi tại [STATUS](../state/STATUS.md).
