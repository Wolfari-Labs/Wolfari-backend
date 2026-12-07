# Travel DSS · Kiểm chứng engine và sức tải trên máy nghiệm thu

Candidate `eba6873c9a346efd55eb24563562278710b834fb`, ngày 06/12/2026. Bốn biên nhận có exit 0, cùng SHA-256 source `7ec78776574ac87012ff3506f75794d54414120f7aaac601b9290ca041dabd45` và dist `243e4c6c514f66e8e4a40c329e4b80bb62aa9a7ea6f290ae7166602719f46895` trước và sau lệnh. File JSON kết quả chứa từng mẫu, thời gian UTC, cấu hình và digest raw artifact. [Engine](P3-load/independent-check.json) · [Solver](P3-load/solver-capacity.json) · [Catalog và OSRM](P3-load/catalog-capacity.json) · [Phân trang](P3-load/validation-paging.json).

## Kết quả đo

Node 24.19.0, Windows x64, Ryzen 7 6800HS, 16 CPU logic và 14.70 GB RAM. Solver dùng fixture có hướng, đủ giờ và thời lượng, với 99/100/101 lượt yêu cầu. Catalog dùng toàn bộ 752.011 POI trong sáu mã của snapshot `bd86c923-b63b-4d2f-89f8-7d350a05b483`; mỗi vùng chạy một truy vấn tên thật lần đầu rồi lặp hai lần. PostgreSQL giữ page cache của máy. OSRM dùng sáu ma trận thật, mỗi ma trận có hai điểm. Cache route PostgreSQL được tạo riêng cho phiên đo, lạnh đối với khóa đầu tiên. [Mẫu solver](P3-load/engine-results.json) · [Mẫu catalog](P3-load/catalog-results.json).

| Workload | Kết quả | n | p50 ms | p95 ms | max ms |
|---|---|---:|---:|---:|---:|
| Tên POI, lần đầu của từng vùng | Có kết quả | 6 | 91.41 | 373.80 | 373.80 |
| Tên POI, truy vấn lặp | Có kết quả | 12 | 92.49 | 351.19 | 351.19 |
| Route cache lạnh | 6 HTTP calls tới OSRM | 6 | 64.72 | 75.34 | 75.34 |
| Route cache đã có dữ liệu | 12 cache hits | 12 | 1.50 | 2.38 | 2.38 |
| Worker mới, 100 lượt | Partial đã kiểm | 1 | 192.55 | 192.55 | 192.55 |
| Worker ấm, 99 lượt | Partial đã kiểm | 3 | 103.87 | 117.76 | 117.76 |
| Worker ấm, 100 lượt | Partial đã kiểm | 3 | 106.84 | 112.48 | 112.48 |
| 18 requests đồng thời, hoàn thành | Partial đã kiểm | 3 | 229.96 | 334.30 | 334.30 |
| Cùng burst, quá queue | DSS_QUEUE_FULL | 15 | 264.59 | 265.07 | 265.07 |
| 500 intervals cùng overlap, trang mặc định | Đủ tổng 124.750 | 3 | 2.14 | 3.14 | 3.14 |
| Cùng input, trang tối đa 500 | Đủ tổng 124.750 | 3 | 0.98 | 1.04 | 1.04 |

Ở cap 100 lượt, solver xếp 50 lượt, giải trình 50 lượt còn lại và dừng sau 20.000 lượt đánh giá. Một worker chạy, 16 request xếp hàng. Trong fixture giữ worker bận, request thứ 18 bị từ chối sau 0.13 ms, 16 request đang chờ hết hạn trong 253.93 ms. Ca hủy đang chạy kết thúc sau 20.91 ms và request kế tiếp nhận được proposal. Worker nhận deadline đã hết trả 0 lượt đánh giá. Mỗi chặng OSRM trong trial cold/warm cho đúng thời lượng có hướng đã pin. [Solver và queue](P3-load/engine-results.json) · [Mẫu route](P3-load/catalog-results.json).

Kiểm riêng qua Gateway→Trip→Travel với PostgreSQL và route HTTP `TEST_FIXTURE`: 100 lượt nhận HTTP 200, một nhóm áp dụng, 50 lượt xếp được và payload 105.924 byte. Request 101 lượt nhận HTTP 422. Hủy HTTP trước khi provider trả kết quả đã đóng kết nối provider đang chờ. DS04 render đúng 200 hoặc 500 cảnh báo ở trang đầu, 23.298 hoặc 58.098 byte cho biểu diễn core. Trang cuối còn một cảnh báo. [Fixture request cap](../../../../scripts/dss/load/api.mjs) · [Kiểm PostgreSQL và cursor](../../../../scripts/dss/integration/scenarios.mjs).

Verifier độc lập chạy 14 test, gồm 64 seed và exhaustive fixtures tối đa tám lượt. Ca lỗi của checker cũ giữ thứ tự đầu tiên có đủ lượt dù chi phí chặng có hướng cao hơn. Ca khác để lọt xung đột với reservation còn giữ và mất ID context. Checker hiện so coverage/travel/wait/disruption/tie-break, chứng minh lại giờ, chặng, số lượt và reservation bằng dữ liệu đầu vào. [Chi tiết 14 test](P3-load/independent-check-results.json).

## Phạm vi và dung lượng

CPU user/system của tiến trình Node đo solver lần lượt là 1,703/0,187 giây, peak RSS 134.819.840 byte, event-loop delay lớn nhất 24,51 ms. Tiến trình client đo catalog+route dùng 0,140/0,172 giây CPU user/system và peak RSS 85.151.744 byte. Các con số này chỉ bao gồm tiến trình Node được đo. Cỡ mẫu được ghi nguyên trong bảng để đánh giá độ biến thiên trên host thử.

| Thành phần | Byte | Cách đối chiếu |
|---|---:|---|
| Thư mục input P1 | 469.046.856 | 44 file trong `.local/dss/artifacts/data/inputs`, gồm metadata |
| PBF đã pin | 333.578.491 | File Vietnam 2026-11-21 |
| 4 output Parquet | 145.212.018 | Tổng trường bytes trong manifest và độ dài file run-04 |
| DuckDB staging lưu lại | 1.731.735.552 | File `run-04/stage.duckdb` |
| Database của clone | 4.860.245.683 | `pg_database_size(current_database())` trong lượt đo |
| Một bộ graph DRIVING | 4.137.607.800 | 26 file đã pin trong manifest graph |
| Dung lượng trống volume worktree | 19.982.647.296 | `statfs` khi kết thúc lượt catalog |

Nếu giữ ba bộ graph có cùng kích thước cho active, candidate và rollback, riêng graph cần 12.412.823.400 byte. Active và rollback trong rehearsal dùng các snapshot cùng PostgreSQL. Dung lượng staging nêu trên là kích thước còn lưu sau build. P1 không lưu chuỗi đo peak RAM/disk của quá trình dựng dataset/graph. Chưa xác minh backup off-host. [Manifest dữ liệu](P1-DATA-MANIFEST.json) · [Manifest graph](P1-07-graph.sha256).

Lần đầu chạy luồng vùng 01 lúc 01:02:51Z, truy vấn tìm quán trong bán kính 4 km gặp PostgreSQL statement timeout 5 giây. Run `accept-01` exit 1, SHA-256 raw log `2c1402d669e8d5229c286645893d6a74cfcb069b2e572d339fc7156d292d86d1`. Lượt `accept-02` sau đó hoàn thành sáu vùng. Các p95 catalog ở bảng trên đo tìm theo tên, không bao phủ phân bố độ trễ của truy vấn bán kính trên server lạnh. [Cách chạy tìm kiếm](../../../../scripts/dss/load/catalog.mjs).
