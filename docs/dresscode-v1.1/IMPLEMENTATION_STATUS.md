# Dresscode V1.1 — implementation checkpoint

Mốc ảnh tham khảo **10/12/2026**: đủ 77/77 phong cách, gồm 44 URL gốc giữ lại,
4 URL gốc sửa/thay nguồn và 29 ảnh bổ sung. Catalog, gợi ý, read model và Web mock
dùng cùng metadata nguồn; không đổi dữ liệu biên tập ban đầu hoặc DB.
Chi tiết: [Dresscode v13 images](../architecture/dresscode-v13-images.md).

Mốc hiện hành **10/12/2026 — catalog v13, Trip V020**: thư viện 77 phong cách,
gợi ý ba tiêu chí 50/30/20, tối đa sáu phương án, adapter thời tiết và giữ nguyên
tham chiếu lịch sử. Chi tiết và giới hạn POI:
[Dresscode v13 integration](../architecture/dresscode-v13-integration.md).
Các mốc tám kiểu/v4/V019 bên dưới được giữ để truy vết lịch sử.

Ngày: 09/12/2026, Asia/Saigon. Cơ sở nghiệp vụ: `writing-block.md` v1.3 và sổ quyết định trong roadmap. Tên V1.1 chỉ phiên nâng cấp; REST typed dùng `schema_version: 2`.

## Phạm vi đã triển khai

- BE-01…11: typed rules, canonical resolver, bốn scope, subset, manual session, nháp, round/question, first-vote lock, current/as-of membership, cutoff, OWNER/winner, atomic replacement.
- BE-12/13: tối đa sáu ảnh JPEG/PNG riêng tư cho mỗi phương án, member upload/contribution, moderation có audit, bảo vệ staged/linked media và lịch sử.
- BE-14: catalog nội bộ có tám kiểu kèm ảnh tham khảo có nguồn; API gợi ý tối đa hai kiểu phù hợp nhất trong scope, giao diện dành ô thứ ba cho FREE và không hiển thị toàn bộ catalog. Xếp hạng theo số occurrence phù hợp, rồi thứ tự xuất hiện đầu trong lịch trình, sau đó priority/ID. Gợi ý hiện hỗ trợ trekking/hiking và áo dài tại đúng định danh Hội An đã kiểm chứng; sáu kiểu truyền thống còn lại chưa có ánh xạ POI tự động được xác minh. Nhập tay/upload vẫn hoạt động; không suy diễn quy định từ tên địa điểm hoặc thay thuật toán màu/clothing notices.
- BE-15: các writer legacy, PlanItems và recommendation Apply từ chối ghi Dresscode mới không typed; historical receipts vẫn replay. Giữ confirmed legacy nguyên văn, read-only; migration hủy unconfirmed legacy polls và giữ votes/options/history.
- BE-16/17: Plan/workflow/PDF dùng cùng resolver; PDF ghi legacy là dữ liệu cần rà soát. Audit, receipt/outbox, nguồn thông báo theo từng thuộc tính; thay đổi lịch/phạm vi chỉ thông báo khi effective attributes đổi.
- FE-01…09: API/mock repository, board/editor/ballots, OWNER panel, missing-question reround, preview/replacement, media, empty/manual library, itinerary chip và manual session controls. Giữ shell, route và design system hiện có.

Schema additive `dresscode_v11_*` giữ nguyên bảng legacy. V011 là nền; V012 bổ sung description của phương án; V013 bảo vệ chuỗi replacement, preserved attributes và shared selection; V014 bảo vệ mode của phương án bình chọn mới và cho phép danh sách biến thể rỗng; V015 bổ sung lựa chọn GARMENT `FREE`; V016 lưu định danh ảnh/thẻ trang phục curated riêng với private media. Không sửa migrations cũ.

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

## Cập nhật: trang phục tự do và phiếu đủ câu hỏi — 09/12/2026

Quyết định tiếp theo của người dùng thay thế giới hạn GARMENT của mốc V014: bình chọn mới cho phép trang phục `REQUIRED` hoặc lựa chọn chính thức `FREE`; `INHERIT` và `RECOMMENDED` vẫn không được công bố làm phương án mới. COLOR vẫn chỉ nhận `FIXED`. V015 cập nhật trigger bằng migration tiến tới, giữ nguyên V014 cùng mọi option/vote/decision đã có. FREE thắng được ghi nguồn `POLL`, dừng kế thừa trang phục cấp trên và vẫn phải bình chọn lại nếu muốn thay bằng quy ước khác.

Mỗi lệnh VOTE mới phải gửi đúng một lựa chọn cho từng thuộc tính trong `round.attributes`. Vòng chung màu/trang phục cần cả hai; vòng bổ sung chỉ hỏi trang phục cần đúng câu trang phục. Service kiểm tra đầy đủ tập câu hỏi và tất cả option trước khi ghi. Lỗi ở câu sau không để lại phiếu câu trước, dấu first-vote, audit hoặc receipt. Khi vòng còn OPEN, thành viên có thể gửi lại phiếu đầy đủ để đổi lựa chọn.

Phiếu từng câu của phiên bản cũ được giữ nguyên; không backfill hoặc loại khỏi tally. Receipt cũ được xác minh và phát lại trước kiểm tra phiếu đầy đủ mới. Các luồng đọc, đóng theo deadline, chờ kết quả còn thiếu và mở vòng bổ sung vẫn xử lý lịch sử này; first-vote lock, OWNER/winner-only, áp dụng chung mọi kết quả và bảo vệ POLL không đổi.

Kiểm chứng cho delta hiện tại: **633/633 Vitest tests trên 74 file**, **26/26 migration tests**, Trip build, scoped ESLint/Prettier và contract lint/check đều PASS. Focused suite **111/111** nằm trong suite rộng, không cộng lặp. PostgreSQL disposable bao phủ V014→V015/replay với partial votes và official decision không đổi, công bố FREE từ nháp, FREE thắng với evidence POLL và các mode vẫn bị cấm. Service integration kiểm tra lỗi phiếu toàn bộ không có side effects, đổi phiếu đầy đủ, phát lại receipt partial cũ, giữ quy ước chính thức khi thiếu kết quả và FREE chặn inheritance/DIRECT.

```text
corepack pnpm exec vitest run apps/trip-workspace-service apps/api-gateway packages/contracts apps/automation-service/src/dresscode-notification scripts/foundation.test.ts --maxWorkers=3
node --test scripts/dresscode-v11-migration.test.mjs scripts/dresscode-v11-replacement-migration.test.mjs scripts/dresscode-v11-poll-options-migration.test.mjs scripts/dresscode-v11-free-garment-migration.test.mjs
corepack pnpm --filter @wolfari/trip-workspace-service build
node scripts/contracts.mjs lint
node scripts/contracts.mjs check
```

Catalog/curation ảnh trang phục chưa nằm trong delta này; thư viện tiếp tục trả rỗng trung thực. Không migration DB người dùng hoặc triển khai dịch vụ; các gate hệ thống/browser phía dưới vẫn chưa được nghiệm thu bởi kết quả local này.

## Cập nhật: gợi ý kiểu trang phục theo hoạt động và ảnh tham khảo — 09/12/2026

`GET /dresscode/outfit-library?schema_version=2` nhận scope typed, subset `activity_ids` dạng CSV và `expected_plan_version` tùy chọn; thiếu scope mặc định TRIP để giữ tương thích. Service kiểm tra thành viên, phiên bản, phạm vi/subset bằng resolver hiện có, bao gồm manual session. Đây là lần đọc REPEATABLE READ READ ONLY: không tạo receipt/audit/vote, không đóng vòng hết hạn, không đổi Trip revision hay gọi dịch vụ/nguồn ảnh bên ngoài.

Theo yêu cầu tiếp theo, `outfits` chỉ trả tối đa hai kiểu khác nhau phù hợp trong scope, kèm activity IDs và lý do. Xếp hạng theo số occurrence phù hợp giảm dần; nếu bằng nhau, kiểu xuất hiện sớm hơn trong thứ tự lịch trình/scope đứng trước, rồi mới đến priority của rule và ID ổn định. Trekking không được ưu tiên cứng trước kiểu khớp nhiều occurrence hơn. Giao diện dành ô thứ ba cho FREE, không hiển thị toàn bộ tám thẻ. `catalog` vẫn giữ metadata tám kiểu để tương thích API.

`TREKKING`/`HIKING` thực trong lịch trình gợi ý trang phục trekking, không để metadata category ghi đè. Áo dài được gợi ý khi selected location có đúng `provider=WOLFARI`, `provider_place_id=dn-pho-co-hoi-an` và loại hoạt động `WALKING`, `SIGHTSEEING`, `CULTURE` hoặc `SHOW`. Quy tắc identity này có nguồn kiểm chứng trong code; không dò chuỗi tên thành phố/địa điểm, không tạo ý định chụp ảnh giả. Chưa tự động gán sáu kiểu truyền thống còn lại khi thiếu bằng chứng POI. FREE giữ là lựa chọn riêng; không gợi ý đồ bơi/đi chùa.

Mỗi option có thể lưu `outfit_id` ổn định. Service và check constraint V016 yêu cầu ID đã biết, GARMENT và tên/mode tương ứng; không nhận URL ảnh từ client. Read projection lấy `reference_image` và attribution từ manifest đã kiểm tra. Private `media_ids` giữ nguyên và được ưu tiên hiển thị. Định danh thẻ đi cùng option qua nháp, publication, vote và confirmation, liên kết với quyết định bằng provenance option ID. First-vote lock ngăn thay/clear reference sau phiếu đầu; option lịch sử nhận NULL, không bị đổi nội dung hoặc evidence.

Ảnh là liên kết tham khảo bên thứ ba, có `usage_status=REFERENCE_ONLY` và attribution, không được trình bày như ảnh Wolfari sở hữu/đã được cấp quyền. Manifest có đủ tám ảnh; mapping tự động giới hạn do thiếu bằng chứng ngữ cảnh cho sáu kiểu còn lại, không phải thiếu ảnh.

Kiểm chứng local: **643/643 Vitest tests trên 75 file**, **30/30 migration tests**, Trip/Gateway builds, scoped ESLint/Prettier và `git diff --check` PASS. Focused **118/118** nằm trong suite rộng. Sau lần chạy rộng, quy tắc văn hóa được chuyển thành cấu hình khai báo đủ bảy kiểu, với sáu danh sách POI rỗng có chủ đích; đầu ra không đổi. Đã chạy lại catalog/workflow **45/45**, Trip build và scoped lint cho cấu hình cuối; không ghi lần chạy rộng trước đó thành một lần full rerun sau refactor. Test mới bao phủ loại hoạt động thực trước category, exact Hội An/negative guesses, de-dup/ranking, scoped read-only/member/version/subset/manual session, catalog thủ công khi không khớp, ảnh qua workflow, private media riêng, chống giả ID/tên/URL, V015→V016/replay và first-vote lock. OpenAPI thêm schemas ảnh/catalog/gợi ý, query scope và reference fields. Sau khi đồng bộ riêng fingerprint Dresscode, REST inventory **190 operations**, contract lint/check đều PASS; delta Finance vốn có được giữ riêng.

```text
corepack pnpm exec vitest run apps/trip-workspace-service apps/api-gateway packages/contracts apps/automation-service/src/dresscode-notification scripts/foundation.test.ts --maxWorkers=3
node --test scripts/dresscode-v11-migration.test.mjs scripts/dresscode-v11-replacement-migration.test.mjs scripts/dresscode-v11-poll-options-migration.test.mjs scripts/dresscode-v11-free-garment-migration.test.mjs scripts/dresscode-v11-outfit-reference-migration.test.mjs
corepack pnpm --filter @wolfari/trip-workspace-service --filter @wolfari/api-gateway build
node scripts/rest-contracts.mjs
node scripts/contracts.mjs lint
node scripts/contracts.mjs check
```

Không migrate DB người dùng, deploy hoặc thay dữ liệu/engine Travel DSS. Các gate live/backend/browser và quyền phát hành ảnh bên thứ ba vẫn được đánh giá riêng.

**Delta giới hạn hai kiểu và thứ tự theo occurrence:** đã sửa code/contract theo yêu cầu mới và dừng sau chỉnh sửa. Không chạy hoặc sửa tests, build, lint hay checks theo chỉ định của người dùng; các số PASS phía trên thuộc mốc trước delta này.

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
- Catalog và giới hạn gợi ý hiện hành theo mục **Tích hợp catalog v4** bên dưới. Các mô tả tám mẫu/hai gợi ý ở mốc trước là lịch sử; việc nhập nguồn mới vẫn không đồng nghĩa quyền ảnh đã được phê duyệt.

Rollback ứng dụng: dừng typed writers/UI, giữ schema và history; không xóa bảng hoặc đưa phiếu typed vào workflow legacy. Chỉ bật legacy writer khi đã có phương án tương thích được kiểm chứng.

## Bảo toàn và Git

Nhánh backend: `feat/dresscode-outfit-suggestions`. Nhánh frontend: `feature/dresscode-v1.1`. Nền backend đã commit tại `1a5f7e6`; UI nền tại `ebe5643`.

32 file local có trước được ghi nhận bằng SHA-256 ở Temp trước triển khai. Các file Finance/Automation/shared catalog không được gom vào commit Dresscode. Riêng `runtime-inventory.json` nhận thêm Dresscode routes/fingerprints; index chỉ stage delta Dresscode, giữ delta Finance vốn có trong working tree. Không reset/stash/checkout để làm sạch workspace.

## Tích hợp catalog v4 — 09/12/2026

Đã đọc/đối chiếu hai file `wolfari_concepts_anh_theo_dia_diem_v4_ngu_than.xlsx` và `.json` do người dùng cung cấp. JSON là nguồn runtime, Excel là bản biên tập/duyệt ảnh. Kết quả đối chiếu và các ô Excel còn thông tin cũ ghi trong `docs/architecture/dresscode-concepts-v4-import.md`.

- Nhập đủ **38 concept, 36 màu và 190 quan hệ** vào snapshot TypeScript có SHA-256 nguồn, không phụ thuộc file ngoài repository khi chạy/deploy. Giữ lookup 20 ID/tên lịch sử, không viết lại phiếu hoặc quyết định cũ.
- Dùng mô hình `place-duration-v1.1`, thay defaults thuật toán 1.0 của nguồn. Điều kiện thời lượng theo từng lượt; S chỉ xếp hạng; P riêng cho khám phá; coverage theo giờ và từng ngày. Sai số `1e-12` giữ đúng ngưỡng 60%/70%/50%, sắp occurrence trước khi cộng và phá hòa bằng ID.
- Gợi ý normal tối đa 3; special chỉ trả cho `ACTIVITY` để hiển thị tại chi tiết lượt ghé. Không dùng tên chuyến/tỉnh/thành/ảnh để tự gán concept, đi bộ, hoạt động hoặc thời tiết.
- `GET outfit-library` đọc facts đã lưu. `POST` cùng đường dẫn là preview đọc, bổ sung field thiếu của occurrence thuộc scope; không ghi Plan/receipt/phiếu. Từ chối field đã biết, ID trùng/ngoài scope, ngày ngoài khoảng Trip và giả trạng thái venue/weather. Thời tiết chưa có adapter xác thực thì bỏ W.
- API có phiên bản model/catalog, thông tin thiếu, coverage, cảnh báo và metadata ảnh. Các màu catalog giữ đúng priority. Workflow bình chọn `COLOR`/`GARMENT` và bốn scope hiện hành giữ nguyên; không chuyển sang mô hình vote cả cặp bằng lần nhập dữ liệu này.
- ONOFF/Vietrek là `LINK_ONLY`, URL nhúng null. Ảnh Pexels giữ trạng thái chờ duyệt và nguồn/ghi công; không tự xác nhận quyền hoặc địa danh trong ảnh.
- Migration **V017** mở rộng đúng 58 cặp ID/tên (38 mới + 20 lịch sử), được đăng ký checksum và readiness. V016 giữ nguyên nội dung.

Kiểm chứng backend sau tích hợp:

- **200/200 Vitest PASS trên 7 file**: catalog/engine/preview, workflow PostgreSQL cách ly, Gateway, OpenAPI và foundation. Có ca lưu/bình chọn/chốt `ngu_than_hue`, lịch sử ảnh riêng, preview không ghi dữ liệu và ngày ngoài Trip.
- **27/27 Node migration tests PASS** trên V011/V013/V016/V017; container PostgreSQL cách ly, không dùng DB người dùng.
- Build API Gateway, Trip Workspace và dependencies: PASS. ESLint/Prettier các file liên quan, contract lint/check và REST inventory **191 operations**: PASS.
- Full backend run đạt **3320/3327**; 7 lỗi thuộc `scripts/dress-code.test.ts` vẫn kỳ vọng legacy writer/capability, trong khi luồng hiện tại trả `LEGACY_REVIEW_REQUIRED` và capability false. Test này cùng hai source legacy liên quan không bị sửa trong đợt catalog; không bật lại legacy writer để làm test đạt. Full run này trước ca regression ngày preview cuối cùng; lần scoped 200/200 là bằng chứng sau sửa cuối.
- Đã đối chiếu SHA-256 nguồn, 38 tên chính xác, 58 ID SQL/client và hash OpenAPI generated: PASS. Frontend mock dùng bản sao sinh tự động của cùng pure engine; `node scripts/sync-dresscode-concepts.mjs --check` kiểm tra drift.

Chưa áp V017 vào DB đang dùng, chưa deploy/push/merge. Browser inventory báo host không khả dụng; không có browser visual QA PASS cho đợt này. Trạng thái ảnh vẫn cần duyệt theo nguồn. Gate full frontend và các giới hạn UI ghi tại `Wolfari-web-new/docs/dresscode-v1.1/IMPLEMENTATION_STATUS.md`.

## Màu Tự do trong bình chọn — 10/12/2026

- Bổ sung lựa chọn `COLOR FREE` khi mở hoặc đóng góp phương án vào bình chọn. `COLOR` chỉ nhận `FIXED` hoặc `FREE`; `INHERIT` vẫn không được đưa vào bình chọn mới. Quy tắc `GARMENT REQUIRED/FREE`, tối thiểu hai phương án, khóa sau phiếu đầu tiên và quyền chốt của chủ chuyến giữ nguyên.
- Lựa chọn màu Tự do thắng được lưu với nguồn `POLL`, dừng kế thừa màu từ phạm vi cha và cần bình chọn lại để thay thế như các kết quả đã được nhóm thông qua.
- Migration mới **V018** thay guard phương án bình chọn, có checksum và được đăng ký readiness. Không sửa các migration trước hoặc viết lại phiếu/quyết định cũ.
- **102/102 Vitest PASS** trên domain, workflow PostgreSQL cách ly, OpenAPI và foundation; **4/4 Node migration tests PASS** trên PostgreSQL cách ly. Mock frontend tương ứng **29/29 PASS**.
- TypeScript build cho `packages/database` và `apps/trip-workspace-service`: PASS. ESLint, Prettier các file liên quan và `git diff --check`: PASS.

Chưa áp V018 vào database đang dùng. Backend thực cần chạy migration V018 trước khi khởi động phiên bản mới; kiểm chứng trên đây chỉ dùng database PostgreSQL dùng một lần, không deploy/push/merge.

## Bỏ mức đi bộ khỏi gợi ý — 10/12/2026

Theo yêu cầu người dùng, mô hình `place-duration-v1.2` loại bỏ mức đi bộ khỏi chuẩn hóa ngữ cảnh, điều kiện normal/special, danh sách thông tin thiếu và điểm xếp hạng. Công thức còn K (loại địa điểm), D (thời lượng lượt ghé) và W khi có thời tiết được xác thực; các trọng số còn lại được chuẩn hóa lại. Quy tắc địa điểm, thời lượng, buổi ghé, nội quy và coverage vẫn áp dụng.

Preview/OpenAPI không nhận `walking_level`. Trường walking cũ trong metadata và snapshot catalog không còn ảnh hưởng kết quả; giữ nguyên JSON/XLSX nguồn và lịch sử Dresscode. Đồng bộ lại pure engine và API types của frontend, không cần migration cho thay đổi này.

Kiểm chứng: engine/preview **121/121**, service **43/43** trên PostgreSQL cách ly và Gateway/OpenAPI **27/27** đạt. Build Trip Workspace, scoped ESLint/Prettier, contract lint/check và REST inventory 191 operations đạt. Không triển khai hoặc thay dữ liệu database đang dùng.

## Bình chọn một bộ phối hoàn chỉnh theo HTML v20 — 10/12/2026

Phương án mới ghép đúng một kiểu trang phục với một màu bằng `combination_id` UUID chung trên hai option `GARMENT`/`COLOR`. Bản nháp ghép cặp phải có đủ hai thuộc tính và ánh xạ một–một, tối đa 10 bộ; mở lại bình chọn cũng hỏi lại cả hai và xóa cả hai kết quả đang chờ. Chọn phiếu hoặc chốt kết quả chỉ nhận hai option thuộc cùng một bộ, kể cả khi hòa phiếu; không ghép hai người thắng độc lập thành bộ mới.

Cùng một màu hoặc kiểu có thể xuất hiện trong nhiều bộ. Bộ trùng toàn bộ bị từ chối theo HEX/màu Tự do và tên kiểu đã chuẩn hóa hoặc kiểu Tự do; nhãn, ảnh và biến thể lịch sử không tạo một bộ khác. Metadata ghép cặp không được coi là sửa nội dung concept catalog đã lưu.

`POST /trips/{tripId}/dresscode/proposals/{proposalId}/combinations` với `schema_version: 2`, `color`, `garment`, `expected_plan_version` thêm nguyên bộ trong cùng transaction; server cấp UUID chung. Lệnh dùng khóa Trip, quyền, phiên bản Plan, audit và receipt idempotency hiện có. Nháp yêu cầu người được sửa Plan; bình chọn đang mở cho thành viên góp trước phiếu đầu tiên. Sau phiếu đầu tiên, phương án vẫn bị khóa. Endpoint thêm một option độc lập không nhận poll đã ghép cặp.

Migration **V019** thêm cột nullable, unique index cho từng thuộc tính trong cặp và guard database kiểm tra cả cặp/phiếu/quyết định; checksum và readiness đã cập nhật. Option, snapshot vòng, phiếu từng phần, kết quả và quyết định cũ không có metadata vẫn giữ cách đọc/bình chọn độc lập, không suy ra cặp từ thứ tự hoặc gộp phiếu lịch sử.

Kiểm chứng:

- **126/126 Vitest PASS trên 5 file** domain, workflow PostgreSQL cách ly, Gateway, OpenAPI và foundation; sau ca regression ghép concept catalog đã lưu, chạy lại toàn bộ workflow **47/47 PASS**. Tổng các file được kiểm chứng hiện gồm **127 tests**.
- Node migration V019/V018/replacement: **16/16 PASS**; sau bổ sung kiểm tra đủ hai thuộc tính trong metadata proposal/round, chạy lại V019 **4/4 PASS**. Kiểm tra upgrade/replay giữ nguyên phiếu từng phần và khóa cũ; transaction chứa nửa cặp hoặc phiếu chéo cặp rollback hoàn toàn.
- Build Database/API Gateway/Trip Workspace, scoped ESLint/Prettier, contract lint/check, REST inventory **192 operations** và `git diff --check`: PASS.

Tất cả kiểm thử database dùng PostgreSQL dùng một lần. Chưa áp V019 vào database đang dùng, chưa deploy/push/merge. API thật cần V019 trước khi chạy phiên bản này; kết quả kiểm chứng backend không thay thế kiểm tra giao diện hoặc luồng Gateway–storage thực.

## Chặn tạo Dresscode trùng phạm vi — 10/12/2026

Lệnh tạo mới và đổi phạm vi bản nháp kiểm tra proposal đang chờ (`DRAFT`, `VOTING`, `CLOSED`) và Dresscode đã chốt đang áp dụng trong cùng `scope_key`. Khi bị trùng, trả lỗi `REPLACEMENT_PENDING` hoặc `DRESSCODE_SCOPE_OCCUPIED` cùng thông tin bản hiện có; không ghi đè Dresscode cũ. Kiểm tra nằm trong transaction giữ khóa Trip, dùng chung quyền, phiên bản và receipt hiện có.

Luồng thay thế rõ ràng vẫn nhận `base_decision_id` đúng với quyết định đang áp dụng. Sửa một bản nháp thay thế đã lưu được giữ nguyên base khi phạm vi và fingerprint cũ còn khớp; đổi bản nháp khác vào phạm vi đã có Dresscode không tự trở thành thay thế. Giữ cơ chế phạm vi lồng nhau `TRIP → DAY → SESSION → ACTIVITY`.

Dresscode legacy độc lập và quyết định legacy đang active cũng giữ phạm vi. Trường đọc `legacy[].reserves_scope` phân biệt bản đang áp dụng với mirror lịch sử đã kết thúc; các dòng lịch sử vẫn được trả nguyên trong danh sách. Không cần migration hoặc thay đổi hợp đồng scope/thời gian.

Người dùng xác nhận chỉ chặn trùng toàn bộ khoảng thời gian. `DAY` và `SESSION` cùng ngày vẫn được phép tồn tại đồng thời ở cả hai chiều; có `DAY` không chặn tạo từng buổi và có một buổi không chặn tạo cả ngày. Bổ sung regression cho quyết định đã chốt, legacy và trường hợp trùng đúng buổi; occupancy **22/22 PASS**, không đổi thuật toán hoặc service.

Kiểm chứng backend:

- Scope occupancy **17/17**, typed domain **34/34**, workflow PostgreSQL dùng một lần **52/52 ca được chạy PASS**. Hai ca đọc catalog có kỳ vọng cũ được loại khỏi lần chạy cuối bằng bộ lọc tên, không sửa hoặc đánh dấu skip trong source.
- Lần chạy đầy đủ workflow trước đó có hai lỗi độc lập ở `OUTFIT_LIBRARY`: tập ID gợi ý cũ không khớp catalog hiện tại và kỳ vọng catalog 77 phần tử so với thực tế 61. Hai ca không đi qua lệnh lưu proposal hoặc guard mới; không coi chúng là PASS.
- Build Trip Workspace, scoped ESLint, Prettier và kiểm tra whitespace đạt. Chưa deploy, áp migration hoặc thay đổi database đang dùng.

## Thêm trực tiếp ở phạm vi riêng — 10/12/2026

Tạo Dresscode ở phạm vi con khác `scope_key` được phép lưu trực tiếp, kể cả khi quy ước nền của cả chuyến/ngày được chốt bằng bình chọn. Quyết định và phiếu ở phạm vi cha giữ nguyên; thứ tự ưu tiên phạm vi xác định trang phục áp dụng tại từng hoạt động.

Bảo vệ `POLL` chỉ yêu cầu bình chọn lại khi thay thế nội dung đã bình chọn tại đúng `scope_key`. Giữ kiểm tra trùng phạm vi, quyền chủ chuyến, phiên bản, fingerprint và khóa nội dung sau phiếu đầu tiên. Áp dụng cùng quy tắc cho nguồn legacy và frontend mock; thay thế điều kiện cũ chặn mọi phạm vi con kế thừa từ `POLL`.

Kiểm chứng trọng tâm trên PostgreSQL dùng một lần: **4/4 PASS** cho lưu trực tiếp ở phạm vi con, bảo vệ nguồn `POLL` tại cùng phạm vi, chặn tạo mới trùng phạm vi và khóa nội dung sau phiếu đầu tiên. 50 ca ngoài bộ lọc không được chạy trong lần này.
