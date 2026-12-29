# Database và migration Wolfari

> Demo1 (28/10/2026): thêm **Trip V003**, nullable `activities.scheduled_date` và CHECK loại trừ timestamps; không backfill ngày, không sửa V001/V002. Readiness yêu cầu V003. [Phụ lục](../architecture/demo-1-addendum-v1.0.md), [kiểm chứng upgrade/constraint](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/architecture/demo-1-backend-validation.md). Không đổi số bảng/FK. Mermaid đồng bộ thêm Finance V002 và Automation V002–V005; SQL là nguồn constraint/index chuẩn.

Năm file `apps/<service>/migrations/V001.sql` là baseline PostgreSQL 16+ hiện có. Local dùng PostgreSQL 17 theo image/digest trong Compose. SQL gốc được giữ nguyên; ứng dụng dùng pg.

## Chạy và kiểm tra

Sử dụng Node 24 và phiên bản pnpm đã ghim. Chạy `corepack pnpm install --frozen-lockfile` tại thư mục Backend, sau đó chạy `corepack pnpm env:init` trên máy mới. Với máy đã có dữ liệu, giữ lại cấu hình và volume cũ. Khởi động Docker Desktop và chạy `corepack pnpm infra:up`.

```sh
corepack pnpm db:status
corepack pnpm db:doctor --json
```

Doctor đọc catalog PostgreSQL và lịch sử trong một snapshot chỉ đọc cho từng DB. `--service` giới hạn lệnh vào một dịch vụ. Dùng `node scripts/cli.mjs db:doctor --json` nếu chỉ cần JSON. `db:status` chấp nhận phiên bản đang chờ, còn `db:doctor` trả mã thoát 0 khi mọi DB đã chọn đều `OK`.

| Kết quả        | Cách xử lý                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `OK`           | Đủ migration, các chữ ký schema được kiểm tra đều khớp.                                                    |
| `PENDING`      | Máy mới hoặc có migration bổ sung. Đọc danh sách đang chờ rồi chạy migrate.                                |
| `KNOWN_LEGACY` | Làm theo quy trình sửa lệch phiên bản bên dưới trước khi migrate.                                          |
| `ERROR`        | Dừng, kiểm tra quyền truy cập, manifest, lịch sử hoặc schema bằng `db:inspect`. Không tự gán số phiên bản. |

Khi các DB chỉ còn `OK` hoặc `PENDING`, chạy các lệnh sau.

```sh
corepack pnpm db:migrate
corepack pnpm db:doctor
corepack pnpm dev
```

Ở terminal khác chạy `corepack pnpm dev:check`. Status, doctor, migrate và inspect hỗ trợ `--service identity|trip|travel|finance|automation`. Runner lấy credential riêng từ `apps/<app>/.env`. Đối chiếu DB đích trước khi vận hành. Lệnh CLI này dùng cấu hình development và không tự chọn cấu hình demo, trial hoặc stack.

## Xử lý lệch phiên bản đã biết

Chỉ chạy lệnh cho dịch vụ mà doctor báo `KNOWN_LEGACY`. Mặc định `db:repair` chỉ đọc. Dừng tiến trình ghi vào DB đó và chuẩn bị phương án khôi phục được kiểm chứng trước khi dùng `--apply`. Các thao tác thêm chỉ mục có thể giữ khóa trong thời gian chạy. Lệnh từ chối schema thiếu một phần hoặc sai cấu trúc. Lỗi khóa hoặc lỗi DDL sẽ rollback transaction sửa. Chạy lại doctor trước khi thử lại.

| Chữ ký            | Thao tác sau khi xác nhận                                                                                                                                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRIP_V004`       | Cột mã địa điểm đã rộng 2048 nhưng thiếu toàn bộ cột, ràng buộc và chỉ mục của ảnh trang phục. Thêm đúng phần thiếu, kể cả khi lịch sử đã lên V024.                                                                                                                                                                        |
| `AUTOMATION_V007` | Bảng `price_provider_limits` có đúng cấu trúc V009 nhưng thiếu cột `reminders.private_context` và bốn chỉ mục của V007. Bổ sung phần thiếu và ghi nhận V009, giữ các giới hạn hiện có. Với DB dừng ở V007, V008 sẽ vô hiệu hóa đăng ký push cũ để thiết bị đăng ký lại. Với DB đã ở V008, không chạy lại bước vô hiệu hóa. |

```sh
# Ví dụ khi chỉ Trip bị lệch. Thay trip bằng automation nếu doctor báo lỗi cho Automation.
corepack pnpm db:repair --service trip --json
corepack pnpm db:repair --service trip --apply
corepack pnpm db:status
```

Lặp lại với dịch vụ bị lệch còn lại nếu có, rồi chạy `db:migrate` và `db:doctor` như trên. Chạy lại repair trên schema hợp lệ không ghi thay đổi. Không chạy SQL tạm của máy khác, sửa file migration đã phát hành hoặc xóa volume để đồng bộ.

## Phiên bản tối thiểu của dịch vụ

| Database | Role | Phiên bản | Số bảng gồm schema_migrations |
| --- | --- | --- | ---: |
| identity_db | identity_app | V003 | 8 |
| trip_db | trip_app | V027 | 38 |
| travel_db | travel_app | V014 | 28 |
| finance_db | finance_app | V010 | 20 |
| automation_db | automation_app | V012 | 18 |

Có 107 bảng mô hình, 5 bảng lịch sử và 110 FK trong cùng database. Mỗi role chỉ kết nối DB sở hữu. Khi triển khai, chạy một job migrate trước khi đưa replica mới vào phục vụ. Job kiểm tra trước tất cả các DB được chọn, sau đó kiểm tra lại từng DB dưới advisory lock. Readiness chỉ truy vấn các phiên bản bắt buộc. Không chạy doctor hoặc migrate trên đường xử lý API.

## Hợp đồng runner

- Kiểm tra database/role, checksum SQL trong [manifest SQL baseline](SHA256SUMS.txt), lịch sử đã áp dụng và danh sách migration liên tục từ V001. Checksum DOCX nằm riêng tại [manifest tài liệu](../SHA256SUMS.txt).
- Session advisory lock riêng từng DB, chờ tối đa 30 giây; dùng cùng kết nối đến cuối lượt.
- Gửi nguyên SQL có BEGIN/COMMIT; chính file ghi schema_migrations. Không tách theo dấu chấm phẩy hoặc bọc transaction ngoài.
- V001 chỉ chạy khi public schema chưa có đối tượng. Schema có đối tượng nhưng thiếu lịch sử, hoặc lịch sử lạ/không liên tục, bị từ chối.
- Migration đã chạy được bỏ qua. Lỗi dừng lượt; database đã commit giữ nguyên. Chạy lại tiếp tục phần thiếu, không có transaction chung 5 DB.
- Job truyền SHA-256 của file đã kiểm tra qua kết nối dành riêng cho migration. Bản ghi mới lưu digest cùng transaction của SQL. `checksum_source=executed` chỉ áp dụng cho file đã thực thi trong lượt có bằng chứng. Các phiên bản có sẵn khi bổ sung cột checksum mang nhãn `baseline` và được đối chiếu với nguồn hiện tại. Nhãn này không chứng minh nội dung đã chạy trong quá khứ. Dùng runner để cung cấp các giá trị phiên cần thiết.
- Doctor kiểm tra các chữ ký cấu trúc liên quan và phát hiện sai lệch checksum đã lưu. Để điều tra thay đổi thủ công ở các đối tượng khác, dùng `db:inspect` và đối chiếu với một bản cài sạch.
- Khi thêm migration, nối tiếp số phiên bản, thêm SHA-256 vào manifest forward và cập nhật `requiredMigrationCounts` của package database. PR kiểm tra các SQL đã tồn tại ở base SHA bằng `scripts/ci-migration-immutability.mjs`, kể cả khi người sửa đồng thời thay đổi manifest. `corepack pnpm db:test` dùng PostgreSQL riêng để kiểm tra cài mới, nâng cấp từ cả hai lịch sử cũ, dữ liệu còn nguyên, sửa lặp, chặn schema lạ, checksum và readiness.

## Thêm migration

Trip V002 thêm liên kết acceptance cùng Trip, unique EMAIL/PENDING chuẩn hóa và index expiry. Readiness Trip yêu cầu cả V001/V002. Runner đọc thêm [manifest forward](SHA256SUMS.forward.txt), từ chối ghi đè baseline hoặc trùng đường dẫn. Không đổi byte/checksum SQL baseline hoặc V001 đã áp dụng. ACCEPTED legacy thiếu liên kết và duplicate pending phải xử lý có chủ đích trước khi migrate; runner dừng, không tự backfill/xóa dữ liệu. Xem [invitations](../architecture/trip-invitations.md).

Travel V002 thêm `provider_usage` (hạn mức Geoapify bền qua restart). Travel V003 (MAP-POI) tạo extension trusted `pg_trgm`, `unaccent` bằng chính role owner và thêm ba bảng `poi_snapshots`, `pois`, `poi_sources` (hai FK, một snapshot active nhờ partial unique index); readiness Travel yêu cầu V001–V003. Nạp dữ liệu bằng `corepack pnpm poi:load`.

Automation V002 thêm `price_watches.owner_membership_id` và index phục vụ quyền theo đúng vòng đời membership. Nếu đã có watch legacy, migration dừng bằng `PRICE_WATCH_MEMBERSHIP_BACKFILL_REQUIRED`; operator phải xác định membership đúng thay vì suy từ `user_id`. Automation V003 thêm `price_query_attempts.next_attempt_at` cùng partial index để tách lịch retry khỏi hạn lease. V004 thêm alert candidate có lease/dedupe và bảng revision lifecycle Trip. V005 thêm partial index inbox AVAILABLE/unread theo Self mà không đổi bảng hoặc FK. V006 thêm partial index cho ClosureCancelled/FinanceClosed trong inbox_events, không thay bảng/FK hay xóa lịch sử. Readiness Automation yêu cầu V001–V006. Xem [Price Watch Core](../architecture/price-watch-core.md) và [Notification Self Management](../architecture/notification-management.md).

Finance V002 adds private receipt storage metadata; Finance readiness now requires V001–V006. V003 adds the audit-history keyset index without adding tables or foreign keys; see [Finance history](../architecture/finance-history.md). See [Finance receipts](../architecture/finance-receipts.md). V004 adds nullable refund verifier/confirmation columns with CHECK constraints (historical rows stay NULL, never backfilled as verified); see [Finance refunds](../architecture/finance-refunds.md). V005 adds `fund_holder_handovers` with one partial unique index that allows a single NOMINATED/ACCEPTED workflow per Fund; see [Holder handover](../architecture/finance-holder-handover.md). V006 adds `bank_transfer_receipts` (one row per provider transaction, FK to funds and contributions) for incoming transfers reported by a bank webhook; see [bank transfers](../architecture/finance-bank-transfers.md).

Giữ V001 bất biến; thêm V002.sql, V003.sql ở service sở hữu. Mỗi file kiểm tra đúng DB, có BEGIN/COMMIT và INSERT schema_migrations cùng transaction. Thêm SHA-256 theo đường dẫn root vào manifest trong cùng thay đổi có review. .gitattributes giữ byte SQL khi checkout Windows/Linux. Lệnh cần chạy ngoài transaction phải dùng quy trình DBA riêng.

Migration lỗi rollback tại DB sở hữu. Schema đã có dữ liệu cần forward migration, backup/backfill và rollback ứng dụng tương thích; không chạy lại V001 hoặc tự xóa volume.

Script `infrastructure/postgres/bootstrap-databases.sql` dành cho DBA cài thủ công ngoài Docker; không chạy trên instance Compose đã bootstrap. inspect-schema.sql được runner dùng kiểm tra bảng/constraint/index. Test constraint SQL Identity/Trip/Finance kết thúc ROLLBACK và được chạy trên DB thử riêng.

Travel V013 thêm `admin_audit_logs` và ba dòng mặc định trong `provider_configs`. Automation V012 thêm `provider_configs`, `admin_audit_logs` và công tắc giá vé. Cả hai chỉ thêm, không đổi bảng cũ; xem [trang quản trị](../architecture/admin-console.md).

Travel V014 thêm `poi_planning` (hồ sơ địa điểm cho trình lập lịch), hai cột `approved_by`, `approved_on` của `poi_curation_releases` và nguồn giờ `team` của `poi_hours`. Không đổi dòng nào đang có; xem [tuyển chọn điểm du lịch](../architecture/poi-curation.md).

## Nguồn và giới hạn

Review ngày 01-10-2026 khi đó chưa tạo V003–V005; H2 ngày 22-10-2026 bổ sung V003 vì worker cần lịch retry riêng với lease, H3 bổ sung V004 cho alert/lifecycle và Notification I1 bổ sung V005 cho inbox Self. Chưa xác minh nơi các forward migration đã được áp dụng ngoài môi trường thử; không viết lại migration hoặc reset dữ liệu. Bộ Word chính thức được chốt ngày 02-10-2026 gồm [SRS v2.3](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/Wolfari_SRS_v2.3_ChinhThuc.docx), [ERD v1.2](../Wolfari_ERD_Database_v1.2_ChinhThuc.docx) và [DDL/API/Event v1.1](../Wolfari_DDL_API_Event_Specification_v1.1_ChinhThuc.docx). [Hồ sơ đồng bộ](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/history/documentation-update-2026-10-02.md) ghi từng thay đổi, constraints/index, sơ đồ acceptance và kết quả kiểm tra tại thời điểm review.

[Manifest bundle nguồn](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/history/SHA256SUMS.source-bundle.txt) và [manifest trước khi tách tài liệu](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/history/SHA256SUMS.pre-approval.txt) chỉ dùng truy vết lịch sử, không chạy như danh mục file hiện hành. Manifest SQL đang dùng giữ nguyên toàn bộ 10 đường dẫn/checksum SQL; đã bỏ 3 DOCX cũ và 5 Mermaid khỏi manifest này để không trộn tài liệu có thể thay đổi với migration bất biến. Mermaid hiện hành ở `docs/erd/`; checksum ba DOCX chính thức nằm tại `docs/SHA256SUMS.txt`. Xem [hồ sơ chốt](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/releases/2026-10-02-documentation-baseline.md), [validation](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/database/validation.md) và [baseline](../architecture/design-baseline.md).

Hướng dẫn cấu hình, readiness và xử lý lỗi: [môi trường phát triển](../architecture/development-environment.md).
