# Phase 3 · baseline và đối soát nguồn

Ngày 06/12/2026 (Asia/Saigon). Worktree tích hợp và remote cùng HEAD `38fdf4ff844a9d6985eb3e9d846f8075b3939367`. Git chứa đủ tám commit Phase 2 sau `a6928a6`. Đã kiểm hash CP25, report G2, receipts G2 và manifest G1 theo approval. Git source và state G2 có remote đã kiểm. PostgreSQL, dataset, graph, dist, logs và receipt thô của Phase 3 có độ bền LOCAL_ONLY.

## Dữ liệu được tái sử dụng

`python -B ../Wolfari-backend/.local/dss/verify-handoff.py` exit 0. Đã đối chiếu 42 file đầu vào, bốn Parquet, coverage và manifest, 26 file graph DRIVING (4.137.607.800 byte), 1.183 file dist và 11 log G2. SHA-256 graph `376b39165c6e937364f238444dcc3b07a7ebe270ff88318aacc719f2d49150a1`. Overture 2026-10-21.0, OSM 2026-11-21 và 34 polygon từ revision `8b78ba5118715e1fa81769286724db79346abf52`. Chưa có phép phục hồi off-host.

## Đối soát lại toàn bộ bản ghi

Run từ 2026-12-05T20:47:46.138Z đến 2026-12-05T20:48:19.588Z. Đọc Parquet Overture gốc, toàn bộ ID OSM eligible và Golden trong stage DuckDB chỉ đọc, đối chiếu hai chiều bằng EXCEPT ALL với 2,383,635 dispositions. Mỗi canonical có đúng một nguồn accepted. Cả bảy phép kiểm đều ghi 0 sai lệch. File raw gồm 2,164 nhóm disposition theo nguồn, vùng, category, reason và 466 nhóm field quality. Hash các file đầu vào và đầu ra ổn định xuyên suốt. Mục này kiểm file intake. Phần DB strict/CAS và acceptance có receipt riêng.

| Vùng | Canonical POI | Giờ có nguồn | Duration có nguồn |
|---|---:|---:|---:|
| 01 | 247,807 | 1,381 | 0 |
| 22 | 19,753 | 38 | 0 |
| 31 | 43,325 | 122 | 0 |
| 46 | 20,166 | 245 | 0 |
| 48 | 75,109 | 767 | 49 |
| 79 | 345,851 | 1,755 | 0 |

Tổng 752.011 canonical. Hours gồm 4.308 SOURCE_SUPPORTED, 376 PARSE_FAILED, 35.779 NOT_AVAILABLE và 711.548 NOT_FETCHED. Duration thiếu được giữ trong dữ liệu để policy khi lập lịch quyết định có áp ước lượng hay không. Raw JSON `.local/dss/artifacts/p3-gates/source-accounting-01.json`, SHA-256 `ce38b9051aaf2e22314c545ff77c1ed9680175e4c5b47513bdde7e258e7e68ba`. [Biên nhận và input hashes](P3-baseline-runs.json)

## Kiểm tra runtime trên SHA bàn giao

Target `../Wolfari-backend/.local/dss/p3-gates`, HEAD ghim riêng. Build, `dss:integration:test` (16 nhóm, PostgreSQL thật, route fixture) và `db:test` exit 0, source ổn định. `dev:test` exit 1 khi đợi bảy liveness endpoint, DEV_START_TIMEOUT. Phải chạy lại launcher sau khi chẩn đoán và chạy bộ gate trên candidate cuối. Lệnh, thời điểm, thời lượng, exit, source/dist đầu-cuối, log và SHA-256 lưu trong [biên nhận](P3-baseline-runs.json). Kết quả của lần này chỉ áp dụng cho SHA bàn giao.
