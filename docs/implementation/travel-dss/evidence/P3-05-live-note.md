# Nghiệm thu FR-DS02 qua Gateway, Trip, Travel và OSRM

## Release candidate ngày 06/12/2026

Lần chạy release `accept-03` trên commit `eba6873c9a346efd55eb24563562278710b834fb` hoàn thành từ 01:08:49 đến 01:09:36 UTC. Source fingerprint `7ec78776574ac87012ff3506f75794d54414120f7aaac601b9290ca041dabd45`, dist fingerprint `243e4c6c514f66e8e4a40c329e4b80bb62aa9a7ea6f290ae7166602719f46895`, active snapshot và 26 file graph khớp trước/sau. Report SHA-256 `35a93ce2c7e59bb8bc72fab57c469663753536f3fedb05179304cf0bc4717490`. [Chứng từ theo địa bàn](P3-05-live-regions.json) · [Receipt release](P3-05-live-receipt.json)

Cả sáu địa bàn trả proposal có hai lượt ghé, một chặng DRIVING và hai hoạt động đã lưu đúng thứ tự và thời gian sau Apply. Mỗi trip thuộc một tài khoản thử và PostgreSQL Trip riêng của lần chạy. Gateway tìm trên toàn catalog đang active trong bản sao Travel PostgreSQL. Mỗi lượt dùng selection token Travel cấp, rồi đọc lại planning facts qua Gateway trước khi preview. Runner đối chiếu duration theo loại địa điểm và thời gian từ bảng OSRM có hướng truy vấn độc lập, xác nhận preview giữ nguyên Plan và kiểm receipt cùng hai hoạt động sau Apply.

| Mã | Nguồn hai POI | Số lượt yêu cầu / xếp / chưa xếp | Chặng DRIVING (giây / mét) | Hours trên snapshot | Apply |
|---|---|---|---|---|---|
| 01 | Overture | 2 / 2 / 0 | 159,0 / 1.743,4 | NOT_FETCHED | APPLIED |
| 22 | Overture | 2 / 2 / 0 | 116,1 / 1.122,7 | NOT_FETCHED | APPLIED |
| 31 | Overture | 2 / 2 / 0 | 203,1 / 1.659,6 | NOT_FETCHED | APPLIED |
| 46 | Overture | 2 / 2 / 0 | 73,6 / 934,3 | NOT_FETCHED | APPLIED |
| 48 | OSM | 2 / 2 / 0 | 101,2 / 903,3 | NOT_AVAILABLE | APPLIED |
| 79 | Overture | 2 / 2 / 0 | 117,0 / 1.109,3 | NOT_FETCHED | APPLIED |

Cả 12 POI là quán cà phê thật. Duration nguồn có trạng thái NOT_FETCHED. Verifier kiểm 45 phút và nhãn POLICY_ESTIMATE của dss-duration-v1 cho từng lượt. Các proposal COMPLETE về số lượt, INDETERMINATE về tính khả thi do thiếu giờ có nguồn. Profile DRIVING `osrm-5.27.1-mld-driving-376b3916` dùng 26 file graph với tổng dung lượng 4.137.607.800 byte.

### Truy vấn cold chưa đạt

Lần đầu, ở vùng 01, câu tìm quán cà phê trong bán kính 4 km kết thúc khi PostgreSQL hết thời gian chờ. Log server `2026-12-06 01:02:51.381 UTC` ghi `canceling statement due to statement timeout`. Travel ghi `POI_CATALOG_UNAVAILABLE`, Gateway trả HTTP 200 với snapshot rỗng. Runner thoát 1 trước selection và Apply. Định dạng log ban đầu không ghi SQLSTATE. Tham số giao diện và timeout 5 giây được giữ cho lần chạy lại.

EXPLAIN ANALYZE cho cùng truy vấn với tâm đã làm tròn ghi 606,582 ms sau lần lỗi. Index scan dùng `ix_pois_snapshot_category_geo`, trả 8.471 dòng ở bước lọc theo khoảng cách trước khi xếp hạng lấy 40 kết quả, với 9.136 block đọc. Lần chạy hợp lệ trên dữ liệu đã ấm cho các số liệu trong bảng. Phân loại cold và warm phải giữ riêng trong capacity report.

### Chứng từ local

Hai lần chạy dùng `corepack pnpm dss:acceptance --config ../Wolfari-backend/.local/dss/p3-acceptance/run-01.json` và `run-02.json` lần lượt. Chứng từ nằm trong `../Wolfari-backend/.local/dss/p3-acceptance/`. Nội dung report đã loại token và dữ liệu tài khoản. Không phát hành URL kết nối DB.

| Lần | Thời gian UTC | Kết quả | SHA-256 của report |
|---|---|---|---|
| accept-01 | 2026-12-06 01:02:05–01:02:54 | FAIL, chưa Apply | 61d7305993347cb6d7b54f3bd04ba6e5cf7ceaed483eba184d7df98803bbc58d |
| accept-02 | 2026-12-06 01:05:08–01:05:54 | PASS 6/6 | 19fe6f90d5294bfbb185e20394b4a2090d261db965261b5b15390957e3ffedc5 |
| accept-03 | 2026-12-06 01:08:49–01:09:36 | PASS 6/6 trên release candidate | 35a93ce2c7e59bb8bc72fab57c469663753536f3fedb05179304cf0bc4717490 |

HEAD `620375033cd5e02ebc504fe5385e650b883a6e72` có diff Phase 3 tại thời điểm accept-02. Cả hai fingerprint của 1.741 file trong receipt accept-02 là `57059879bf7d8c83576339f3a59ee0885a80b5d042b816ed8f2a8728c2bfdfeb`. Catalog ID `bd86c923-b63b-4d2f-89f8-7d350a05b483`, revision `6a04287359b8203b162b708c176df7ee30e4935c2b5c2ebc9db2ca5684071296`. OSRM image `sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124`. PostgreSQL clone `ef2d64a91df46e41c806fa3c5a5b2851da21b32706a629ad9bc6709c9c6313ba`. Biên nhận cuối được ghim riêng theo source/dist của release candidate.
