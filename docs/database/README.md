# Cơ sở dữ liệu Wolfari

Mỗi dịch vụ có một baseline PostgreSQL 17 ở `apps/<service>/migrations/V001.sql`. Năm file này mô tả schema cuối của Backend `90336eb`, gồm 111 bảng tính cả năm bảng lịch sử và 108 khóa ngoại. Các số phiên bản trong tài liệu nghiệm thu cũ chỉ áp dụng cho lần chạy được ghi ở tài liệu đó.

| Dịch vụ | Database | Role | Số bảng |
| --- | --- | --- | ---: |
| Identity | `identity_db` | `identity_app` | 8 |
| Trip Workspace | `trip_db` | `trip_app` | 38 |
| Travel Intelligence | `travel_db` | `travel_app` | 27 |
| Finance | `finance_db` | `finance_app` | 20 |
| Automation | `automation_db` | `automation_app` | 18 |

## Cài mới và kiểm tra

Dùng [Docker Compose](../architecture/docker-compose-stack.md) để khởi tạo các database trống, chạy migration, rồi khởi động dịch vụ. Chọn `node scripts/stack.mjs full` cho hai web hoặc `node scripts/stack.mjs up` cho backend. Chạy lệnh sau từ repo Backend để xem kết quả.

```sh
node scripts/stack.mjs compose logs migrate
node scripts/stack.mjs check
```

Khi chạy dịch vụ trực tiếp trên máy, `corepack pnpm db:status`, `db:migrate` và `db:doctor --json` đọc URL trong file `.env` của từng app. Chúng trỏ đến môi trường dev riêng. Để kiểm tra stack Docker đang chạy, dùng lệnh Compose phía trên. Tránh khởi động thêm `infra:up` nếu chỉ cần một bộ DB local.

## Kiểm tra tính toàn vẹn

- Runner đối chiếu SHA-256 của file SQL với [manifest](SHA256SUMS.txt), xác minh đúng database và role, rồi lấy advisory lock. Mỗi file tạo schema và ghi receipt trong cùng một transaction. Chạy lại trên đúng baseline giữ nguyên dữ liệu và receipt.
- `schema_migrations` phải có bản ghi `V001` với checksum đúng và `checksum_source=executed`. Readiness kiểm tra checksum của baseline. Job migration còn kiểm tra thứ tự, checksum của từng file và các bảng, cột, index quan trọng.
- Với DB đã chạy chuỗi migration cũ, hãy dừng khi phát hiện lịch sử hoặc checksum khác. Không sửa thủ công `schema_migrations`. Baseline này chỉ hỗ trợ cài mới. Nâng cấp dữ liệu đang dùng trên máy chủ cần một quy trình riêng đã duyệt. Công cụ phát hành vẫn chặn thay đổi schema chưa được duyệt.
- Baseline cung cấp danh mục Dresscode và cấu hình nhà cung cấp ban đầu. Snapshot POI, bản lọc, ảnh trong MinIO và graph OSRM là dữ liệu vận hành riêng.

## Thay đổi tiếp theo

Giữ nguyên byte của các file đã phát hành. Thêm `V002.sql` rồi các phiên bản liên tiếp vào đúng dịch vụ, ghi hash và đường dẫn vào `docs/database/SHA256SUMS.forward.txt` khi có migration đầu tiên sau baseline. Cập nhật `requiredMigrationCounts` trong `packages/database/src/index.ts`. Chạy `corepack pnpm db:test` trên Docker tách biệt và kiểm tra cả cài mới, chạy lại, lỗi checksum và readiness.

CI cho phép đúng một lần chuyển từ bộ 65 file đã biết sang 5 file có hash đã ghim trong `scripts/ci-migration-immutability.mjs`. Các thay đổi khác tiếp tục chịu kiểm tra bất biến theo base của PR. [Kết quả lịch sử](validation.md) được giữ để đối chiếu.
