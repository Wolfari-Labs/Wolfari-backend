# Dresscode V1.1 — implementation checkpoint

Ngày: 09/12/2026, Asia/Saigon. Cơ sở nghiệp vụ: `writing-block.md` v1.3 và sổ quyết định trong roadmap. Tên V1.1 chỉ phiên nâng cấp; REST typed dùng `schema_version: 2`.

## Phạm vi đã triển khai

- BE-01…11: typed rules, canonical resolver, bốn scope, subset, manual session, nháp, round/question, first-vote lock, current/as-of membership, cutoff, OWNER/winner, atomic replacement.
- BE-12/13: tối đa sáu ảnh JPEG/PNG riêng tư cho mỗi phương án, member upload/contribution, moderation có audit, bảo vệ staged/linked media và lịch sử.
- BE-14: thư viện trả rỗng có chủ đích; nhập tay/upload hoạt động đầy đủ. Tái dùng clothing notices theo activity thực, subset và manual session. Không tạo nguồn ảnh/curation hoặc suy diễn quy định từ tên địa điểm.
- BE-15: các writer legacy, PlanItems và recommendation Apply từ chối ghi Dresscode mới không typed; historical receipts vẫn replay. Giữ confirmed legacy nguyên văn, read-only; migration hủy unconfirmed legacy polls và giữ votes/options/history.
- BE-16/17: Plan/workflow/PDF dùng cùng resolver; PDF ghi legacy là dữ liệu cần rà soát. Audit, receipt/outbox, nguồn thông báo theo từng thuộc tính; thay đổi lịch/phạm vi chỉ thông báo khi effective attributes đổi.
- FE-01…09: API/mock repository, board/editor/ballots, OWNER panel, missing-question reround, preview/replacement, media, empty/manual library, itinerary chip và manual session controls. Giữ shell, route và design system hiện có.

Schema additive `dresscode_v11_*` giữ nguyên bảng legacy. V011 là nền; V012 bổ sung description của phương án; V013 bảo vệ chuỗi replacement, preserved attributes và shared selection; V014 bảo vệ mode của phương án bình chọn mới và cho phép danh sách biến thể rỗng. Không sửa migrations cũ.

Hai thuộc tính của một proposal phải có đủ kết quả trước khi áp dụng cùng transaction. COLOR ready + GARMENT không có phiếu không được áp dụng riêng hay điền DIRECT. DIRECT không vượt POLL ở cùng scope, scope con hoặc scope hiện chưa có activities. Đổi shared selection phải đưa mọi thuộc tính đang có vào proposal để tránh âm thầm đổi hiệu lực phần được giữ lại.

## Cập nhật UX/API — 09/12/2026

`POST /api/v1/trips/{tripId}/dresscode/recommendations` với `schema_version: 2` trả **200** để xem trước gợi ý màu cho cả luồng lưu trực tiếp và tạo bình chọn. Request dùng scope/subset typed; response giữ thứ tự xếp hạng Travel và bổ sung `schema_version`, `scope`, `plan_version`. Giao diện dùng `id/name_vi/hex` làm ô màu chọn nhanh, không dùng ảnh màu. API kiểm tra lại membership, phiên bản Plan và quyền gửi constraints sau lời gọi Travel; không tạo recommendation, receipt, audit, vote hoặc đổi revision của Trip.

Không cần `Idempotency-Key` ở chế độ xem trước typed. API không có `schema_version` giữ nguyên hành vi legacy: lưu recommendation, yêu cầu khóa chống lặp và trả **201**. Thuật toán/bằng chứng màu không đổi; không thêm migration, proto hoặc nguồn catalog trang phục. Thư viện outfit vẫn trả rỗng trung thực khi chưa có curation.

Delta này đã đạt **64/64 tests trong 5 file** (gợi ý màu, service hiện có, Gateway, OpenAPI và Travel ranking), scoped ESLint, TypeScript Trip/Gateway, contract lint/check và REST inventory **190 operations**. Contract check xác nhận catalog/generated sources tái tạo đúng. Đây là kiểm chứng riêng cho delta UX/API; không cộng vào hoặc thay thế kết quả suite mở rộng ở mốc trước.

## Bổ sung: bình chọn bắt buộc, bỏ nhập biến thể — 09/12/2026

Theo yêu cầu tiếp theo của người dùng, phương án đưa vào vòng bình chọn mới chỉ được dùng COLOR `FIXED` và GARMENT `REQUIRED`. Service kiểm tra khi mở vòng từ draft, mở vòng bổ sung và khi thành viên góp phương án; trigger V014 chặn cả ghi trực tiếp vào database. Nháp/direct vẫn hỗ trợ các mode cũ. Không chuyển đổi hay diễn giải lại mode của vòng đã công bố trước nâng cấp; vòng lịch sử vẫn đọc, bỏ phiếu và xác nhận theo nội dung ban đầu.

Form không còn nhập/gửi `accepted_variants`. REST cho phép bỏ trường này hoặc gửi mảng rỗng; domain chuẩn hóa thành `[]` trước persistence. Biến thể lịch sử vẫn được giữ và đọc; không xóa dữ liệu cũ.

Kiểm chứng cuối cho thay đổi này: **632/632 Vitest tests trên 74 file**, **22/22 migration tests**, Trip build, scoped ESLint/Prettier, contract lint/check và REST inventory **190 operations** đều đạt. Suite OpenAPI trong lần chạy rộng bao phủ trường biến thể optional/rỗng và từ chối dữ liệu không hợp lệ. Migration rehearsal dùng PostgreSQL disposable, gồm nâng V013→V014 với options/votes/decisions lịch sử không đổi, tiếp tục vote/chốt vòng cũ, chặn mode mới sai và kiểm tra replay.

```text
corepack pnpm exec vitest run apps/trip-workspace-service apps/api-gateway packages/contracts apps/automation-service/src/dresscode-notification scripts/foundation.test.ts --maxWorkers=3
node --test scripts/dresscode-v11-migration.test.mjs scripts/dresscode-v11-replacement-migration.test.mjs scripts/dresscode-v11-poll-options-migration.test.mjs
corepack pnpm --filter @wolfari/trip-workspace-service build
node scripts/rest-contracts.mjs
node scripts/contracts.mjs lint
node scripts/contracts.mjs check
```

## Bằng chứng và phạm vi kiểm chứng

Suite mở rộng tại mốc runtime `be09999` đã đạt **601/601 Vitest tests, 73/73 files**, **16/16 migration tests**, build Trip/Gateway, scoped ESLint và typecheck. Foundation 17 test nằm trong lần chạy Vitest; không cộng lặp vào tổng. Contract lint/check và REST inventory (190 operations) đã PASS. Bản sửa tiếp theo sắp xếp fingerprint theo occurrence ID để đổi thứ tự lịch trình không làm ballot bị stale; suite workflow PostgreSQL **19/19 PASS**, lint và typecheck PASS cho delta này. Các suite chính:

```text
corepack pnpm exec vitest run apps/trip-workspace-service apps/api-gateway packages/contracts apps/automation-service/src/dresscode-notification scripts/foundation.test.ts --maxWorkers=3
node --test scripts/dresscode-v11-migration.test.mjs
node --test scripts/dresscode-v11-replacement-migration.test.mjs
corepack pnpm --filter @wolfari/trip-workspace-service --filter @wolfari/api-gateway build
node scripts/rest-contracts.mjs
node scripts/contracts.mjs lint
node scripts/contracts.mjs check
```

Workflow/migration/notification/synchronization tests dùng PostgreSQL disposable. Media tests dùng PostgreSQL disposable và MinIO mock; HTTP proxy tests có server HTTP thật và RPC stub. PDF được render bằng PDFKit với Nunito, trích chữ bằng Poppler và kiểm tra trực quan toàn bộ các trang test.

## Gates chưa nghiệm thu

- BE-18 và FE-10 chưa được coi là release PASS: chưa chạy toàn hệ thống Gateway–gRPC–Travel–Automation–storage thực, push thiết bị hoặc browser thực ở mọi breakpoint.
- Browser smoke bị công cụ dừng: browser host không khả dụng, sau đó native Edge bị chặn vì không xác minh được URL. Không vượt cơ chế kiểm soát; không ghi browser QA là PASS.
- Không migrate DB người dùng, deploy, push hoặc merge. Rollout cần rehearsal trên staging, báo cáo legacy, credentials/storage thật và kiểm tra các client được sử dụng.
- FE hiện có client Plan conflicts từ nhánh khác. Chỉ giữ hai compatibility component schemas có nguồn lịch sử; backend nhánh này chưa có `/plan/conflicts`, không thêm endpoint giả vào OpenAPI.
- Thư viện outfit trống là fallback đã cho phép. Muốn cung cấp catalog có ảnh cần manifest có quyền sử dụng/nguồn curation.

Rollback ứng dụng: dừng typed writers/UI, giữ schema và history; không xóa bảng hoặc đưa phiếu typed vào workflow legacy. Chỉ bật legacy writer khi đã có phương án tương thích được kiểm chứng.

## Bảo toàn và Git

Nhánh backend: `feat/dresscode-outfit-suggestions`. Nhánh frontend: `feature/dresscode-v1.1`. Nền backend đã commit tại `1a5f7e6`; UI nền tại `ebe5643`.

32 file local có trước được ghi nhận bằng SHA-256 ở Temp trước triển khai. Các file Finance/Automation/shared catalog không được gom vào commit Dresscode. Riêng `runtime-inventory.json` nhận thêm Dresscode routes/fingerprints; index chỉ stage delta Dresscode, giữ delta Finance vốn có trong working tree. Không reset/stash/checkout để làm sạch workspace.
