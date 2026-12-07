# G3-20261206 · Gói nghiệm thu Travel DSS

**Quyết định đề nghị:** Project Owner duyệt candidate backend `3bba56e627902b9897bb0e6cc7b9a649d90bf8d4` để merge thông thường vào `main`. G3 kỹ thuật đạt 7/7, phase ở `READY_FOR_REVIEW`, release ở `READY_FOR_APPROVAL`. Target nghiệm thu là bản sao PostgreSQL và OSRM local cách ly. Phát hành production cần quyết định riêng về host, candidate và thao tác. [Manifest](P3-release/manifest.json) · [Runbook](../design/OPERATIONS_RUNBOOK.md)

## Kết quả theo gate

| Gate | Kết quả | Điều đã kiểm |
|---|---|---|
| DATA | PASS | 2.383.635 disposition, 752.011 POI trong sáu vùng, 0 lỗi trong bảy phép kiểm file. DB strict đối chiếu catalog/mapping với Parquet. 507.053 POI ngoài vùng và 507.869 liên kết nguồn có cùng checksum. Null-region thực tế 0→0, fixture riêng kiểm trường hợp có hàng null. [Đối soát DB](P3-02-database.md) |
| ENGINE | PASS | Checker độc lập, 14 test gồm 64 seed và ca liệt kê tối đa tám lượt. Kiểm reservation, giờ mở cửa, route có hướng, context và số lượt. [Biên nhận](P3-load/independent-check.json) |
| TX | PASS | 19 nhóm HTTP/gRPC/PostgreSQL trên fixture riêng. Bao gồm quyền hiện tại, version, TTL, concurrent replay, chọn nhóm/ngày, rollback, NO_CHANGE và outbox. [Các assertion đã chạy](P3-release/postgres-assertions.json) |
| RUNTIME | PASS | Sáu test trip mới đi qua Gateway, chọn POI thật, preview dùng OSRM thật, kiểm độc lập, Apply và đọc lại Plan. 12/12 lượt được xếp, 6/6 receipt APPLIED. [Kết quả từng vùng](P3-05-live-note.md) |
| LOAD | PASS | Ở cap 100 lượt, proposal có một nhóm áp dụng, xếp 50, giải trình 50 chưa xếp sau cutoff. Request 101 trả 422. Queue hữu hạn, hủy đến kết nối provider, DS04 kiểm 124.750 overlap và paging. [Workload và latency](P3-CAPACITY.md) |
| OPS | PASS | Sau kill, một job đã commit được giữ và bảy job còn lại tiếp tục. Migration V007→V008, stale-base CAS, rollback executable/catalog/profile, tính nguyên vẹn Plan đã Apply và replay đều có assertion. Bản graph phục hồi phục vụ đúng sáu ma trận hai chiều. [Diễn tập](P3-release/resilience-assertions.json) · [Recovery](P3-release/recovery.json) |
| RELEASE | PASS | Kiểm SHA, dist, inputs, receipt và file bằng chứng. Hai bản build local cho cùng dist. Bộ unit 2.819/2.819, CI candidate 14/14 job. [Regression](P3-release/foundation-runs.json) · [CI candidate](https://github.com/Wolfari-Labs/Wolfari-backend/actions/runs/47592631351) |

## Dữ liệu thực và chất lượng lịch

| Mã | Canonical trong intake | Lượt yêu cầu / xếp / chưa xếp | Chặng thực (giây) | Apply và đọc lại |
|---|---:|---:|---:|---|
| 01 | 247.807 | 2 / 2 / 0 | 159,0 | PASS |
| 22 | 19.753 | 2 / 2 / 0 | 116,1 | PASS |
| 31 | 43.325 | 2 / 2 / 0 | 203,1 | PASS |
| 46 | 20.166 | 2 / 2 / 0 | 73,6 | PASS |
| 48 | 75.109 | 2 / 2 / 0 | 101,2 | PASS |
| 79 | 345.851 | 2 / 2 / 0 | 117,0 | PASS |

Mỗi vùng dùng hai canonical POI riêng. Lịch của 12 quán cà phê đều có duration 45 phút gắn `POLICY_ESTIMATE`; trạng thái giờ là `NOT_FETCHED` hoặc `NOT_AVAILABLE`. Preview báo `COMPLETE` về số lượt và `INDETERMINATE` về tính khả thi. Trong toàn intake, 4.308 POI có giờ mở cửa được nguồn hỗ trợ. [Chi tiết nguồn, route và receipt](P3-05-live-regions.json)

## Revision, hành vi và dung lượng

- Catalog `bd86c923-b63b-4d2f-89f8-7d350a05b483`, base `fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14`. Overture `2026-10-21.0`, OSM `2026-11-21`, 34 polygon ở `8b78ba5118715e1fa81769286724db79346abf52`. Chỉ DRIVING có graph đã nghiệm thu. [Manifest dữ liệu](P1-DATA-MANIFEST.json)
- Phase 3 truyền hủy request từ Gateway qua Trip và Travel tới provider, bổ sung capability flag, lịch refresh có retry hữu hạn, kiểm rollback và các lệnh kiểm release. 167 endpoint REST giữ nguyên. Phép đo thành công trên candidate runtime `eba6873` được tái xác minh ở `3bba56e`: delta ngoài state/evidence chỉ thay digest của một file Gateway trong inventory. Dist 1.186 file giữ nguyên SHA-256 `243e4c6c514f66e8e4a40c329e4b80bb62aa9a7ea6f290ae7166602719f46895`. [Evidence theo lần chạy](P3-release/foundation-runs.json)
- Build file intake sáu vùng riêng để đo tài nguyên mất **236,25 giây**, peak working set **3,36 GB**, peak tổng độ dài các file **2,08 GB**, còn ít nhất **17,33 GB** trống. Mức CPU đỉnh 408,1% tính theo một core. Có 471 mẫu; phép đo không bao gồm thời gian tạo graph OSRM gốc. Candidate nghiệm thu tiếp tục dùng intake run-04. [Receipt capacity](P3-release/full-build-capacity.json)
- Lần đầu search trong bán kính 4 km tại Hà Nội chạm timeout DB 5 giây trước Apply. Hai lần chạy lại cùng workload hoàn tất sáu vùng. Một lần chạy đồng thời trên host thiếu RAM làm launcher dừng và một lần đọc graph lỗi I/O; launcher và sáu ma trận phục hồi đều đạt khi chạy tuần tự. Đây là giới hạn của máy nghiệm thu. [Cold search](P3-05-live-note.md) · [Phép đo tải](P3-CAPACITY.md)
- Graph MLD 26 file, 4.137.607.800 byte. Bản graph phục hồi và volume clone được giữ trên máy. Chưa có biên nhận phục hồi off-host hoặc tái dựng byte-identical từ Lua/PBF của graph gốc. Timer systemd đã kiểm với fixture; cài đặt timer trên production đang chờ target. [Vận hành và giới hạn](P3-OPS-REHEARSAL.md)

## Kiểm lại và quyết định phát hành

Từ repo root của bản bàn giao, lệnh sau xác minh layout của source và manifest. Checkout mới có EOL khác có thể chạy `prepare_source.py --prepare` trong worktree sạch, sau đó build theo đúng lockfile. Các canonical artifact/runtime của lần nghiệm thu được định danh theo SHA-256 trong manifest.

```sh
python -B docs/implementation/travel-dss/evidence/P3-release/prepare_source.py
corepack pnpm dss:release:check --manifest docs/implementation/travel-dss/evidence/P3-release/manifest.json
```

Runbook định nghĩa `WOLFARI_CONFIG_DIR`, `TRAVEL_ENV`, `INTAKE`, candidate/base và profile theo từng target. Khi đã được cấp target, kiểm config, migration, active pointer, strict gate và CAS ngay trước publish. Dừng nếu base thay đổi, checksum lệch, gRPC lỗi hoặc Plan read-back sai. Rollback áp lên code/config, catalog và graph đã pin; giữ nguyên Plan đã Apply và receipt. Deployment, activation production và cài timer production đều **NOT_RUN**. [Lệnh triển khai và rollback](../design/OPERATIONS_RUNBOOK.md)
