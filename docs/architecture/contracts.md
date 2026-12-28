# Protobuf và event contract Wolfari

## Tổng sau đợt nâng cấp — 23/12/2026

Catalog có **176 RPC**, REST inventory có 229 mục. Yêu cầu Trip V027, Travel V014, Finance V010, Automation V012. Payload `ContributionUpdated` có thêm `replaces_contribution_id` tùy chọn, chỉ có trên sự kiện phát hành khoản góp thay thế; consumer cũ bỏ qua được. Finance nhận thêm source type `CONTRIBUTION_REISSUED` và phải chạy bản mới trước Automation. Lý do xung đột mới: `INSTRUCTION_STILL_VALID`.

## Điểm nổi bật — 27/12/2026

`GetPlaceHighlights` (ApiGateway→Travel) trả `PlaceHighlight`: một `Place` kèm `area`, `priority`, `tip` từ hồ sơ địa điểm của release đang bật. Message riêng nên `Place` và `SearchPlaces` không đổi. Yêu cầu Travel V014. Xem [tìm và duyệt địa điểm](poi-search.md#điểm-nổi-bật-của-một-tỉnh).

## Tìm địa điểm — 23/12/2026

`GetPlace` (ApiGateway→Travel) đưa catalog lên 165 RPC. `SearchPlaces` thêm `cursor`, `exclude_ids` và các trường `search_area`, `suggestions`, `next_cursor`, `curation_release` của `ProviderMetadata`; `Place` thêm `entity_id`, `merged_count`, `curation_role`. Tất cả là trường tùy chọn. Xem [tìm và duyệt địa điểm](poi-search.md).

## Finance sau bàn giao — 23/12/2026

Thêm `ReissueContribution`, `PreviewMemberLifecycle` (Trip→Finance) và `PreviewMemberDeparture`. `GetAccessContextResponse` có thêm `owner_user_id=3`, `active_user_ids=4`, chỉ gửi cho Finance. Mọi field mới là bổ sung; `available_actions` là message riêng để phân biệt “chưa đánh giá” với “không có thao tác”. Finance yêu cầu V010.

## Đồng bộ main — 16/11/2026

Catalog hợp nhất có **130 RPC**: giữ Places/selected locations của trial và nhận Finance handover, bank transfers, Dress Code từ main `fdf83d6`. Generated TypeScript phải sinh lại bằng `contracts:generate`; không sửa tay để che drift.

`SaveSelectedLocation` và `DeleteSelectedLocation` dùng response riêng theo tên RPC, cùng field numbers/types như `LocationMutationResponse` cũ. REST payload và protobuf wire fields không đổi; tên generated response thay đổi nên client gRPC của nhánh trial cần regenerate. Giữ message cũ để không xóa type đã có. Compatibility với remote main được kiểm riêng; đây không phải lời khẳng định source compatibility với trial cũ.

Các số RPC, migration và kết quả trong các mục có ngày bên dưới là **lịch sử**, không phải tổng hiện tại. Migration hợp nhất: Identity V001, Trip V001–V004, Travel V001–V002, Finance V001–V006, Automation V001–V007. Giữ checksum migration đã áp dụng; không reset database.

## Cập nhật demo1 — 28/10/2026

Catalog hiện có112 RPC, thêm `GetPlanPolicy` (ApiGateway→Trip), Membership optional `display_name=7` và Plan day-only fields. Không đổi event schema. Trip yêu cầu V003. [Phụ lục v1.0](demo-1-addendum-v1.0.md) ghi field numbers/null/omission/replay và ảnh hưởng Mobile. Các đợt bên dưới là lịch sử, không phải tổng kết runtime hiện tại.

REST mới: [Plan](../api/plan.openapi.json), [Fund/ledger](../api/finance-fund.openapi.json); cập nhật [policy](../api/trip-core.openapi.yaml), [members](../api/trip-member-lifecycle.openapi.json). Mỗi spec có server prefix riêng; không cộng `/api/v1` hai lần.

`contracts:rest` chạy inventory gate và executable route/projection tests cho6 Plan +8 Fund operations. `contracts:check` cũng chặn inventory drift. [runtime-inventory.json](../api/runtime-inventory.json) là danh mục OpenAPI đã review kèm fingerprints routing source, không phải tự suy ra mọi dynamic route hoặc chứng minh mọi API SRS đã implemented. Health/diagnostics và HTML local token landing không thuộc catalog nghiệp vụ này. Khi source routing đổi, review API, chạy tests rồi dùng `node scripts/rest-contracts.mjs --inventory` để xem candidate và cập nhật inventory. Không chấp nhận fingerprint chỉ để qua CI. YAML extractor chỉ hỗ trợ block style hiện tại; schemas/projections JSON Plan/Fund được compile bằng Ajv trong `demo1-openapi.test.ts`.

## Baseline và phạm vi

Contract mã nguồn được đối chiếu với [DDL/API/Event Specification v1.1](../Wolfari_DDL_API_Event_Specification_v1.1_ChinhThuc.docx), [ERD v1.2](../Wolfari_ERD_Database_v1.2_ChinhThuc.docx), năm V001, Trip/Finance V002 và Automation V002–V006. Bộ tài liệu đã chốt ngày 02/10/2026; catalog mô tả cả hợp đồng mục tiêu, không đồng nghĩa mọi handler đã triển khai.

Package contract chứa contract, type, validator, fixture, metadata topology và client mỏng cho các RPC nội bộ đã bật. Identity đợt 1, Trip core, Plan access và [Trip invitations](trip-invitations.md) đã có handler tương ứng; phần lớn RPC/event handler nghiệp vụ khác chưa được triển khai.

Đợt Finance đọc ngày 14/10 thêm `GetFund` và `ListPaymentDestinations` cho API071/073,
đưa catalog từ 42 lên 44 RPC. Chỉ ApiGateway gọi hai RPC này; Finance kiểm quyền
hiện tại qua Trip trước khi trả dữ liệu. `FundView` giữ nullable budget/closed_at,
`PaymentDestinationView` chỉ có thông tin tài khoản với Owner/Holder. Message
`Fund` cũ của export và năm RPC Finance cũ giữ nguyên field. Xem [Finance API đọc](finance-fund-setup.md).

Đợt ghi tiếp theo thêm `EnableFund`/`ConfirmPaymentDestination`, đưa catalog lên
46 RPC. Hai response riêng dùng oneof resource/Operation, actor chỉ từ Gateway.
Trip Begin response thêm `owner_user_id` ở field mới; Begin/Complete có runtime
cho hai command Fund setup. Finance GetOperationResult/Cancel có runtime cho cùng
phạm vi; ExecuteTripOperation và các command khác vẫn chưa được mở bởi đợt này.

Đợt cấu hình thêm `UpdateFundBudget`, `CreatePaymentDestination` và
`UpdatePaymentDestination`, đưa catalog lên 49 RPC. Ba command đều cần Owner;
Trip guard/recovery và Finance receipt/cancel hỗ trợ đồng thời cả năm command setup.
`BudgetChange` dùng oneof value/clear, `DestinationPatch` giữ optional presence;
response riêng dùng oneof resource/Operation. Không đổi field export hoặc event catalog.

Trên nhánh đóng góp trước khi tích hợp API077, API078 thêm
`CreateContributionRequest`, đưa catalog lên 50 RPC.
Chỉ ApiGateway được gọi; input allocations giữ Money dạng chuỗi, due_at/note có
optional presence. Response riêng dùng oneof ContributionRequestView/Operation,
không có snapshot tài khoản. Trip guard/worker và Finance receipt/cancel nhận thêm
CREATE_CONTRIBUTION_REQUEST. Outbox dùng event ContributionRequested hiện có,
không đổi event schema hoặc migration. Xem [API078](finance-contribution-requests.md).

API079/080 thêm `ListContributionRequests`/`ListContributions` chỉ ApiGateway,
đưa catalog lên52. ContributionRequestView thêm repeated contributions và optional
finance_version ở field12/13, giữ các field cũ. ContributionView riêng giữ Money
string và status string whitelist sáu giá trị, gồm REVERSED; không sửa enum export
ContributionStatus cũ còn thiếu REVERSED. GET có quyền hiện tại mỗi trang và cursor
gắn Fund/filter. Receipt078 mới lưu snapshot đầy đủ; legacy receipt không có hai
field mới vẫn giữ metadata shape cũ. Xem [OpenAPI078–084](../api/finance-contributions.openapi.json).

API081–084 thêm UpdateContributionRequest, UpdateContributionAmount, WaiveContribution
và CancelContribution, chỉ ApiGateway; catalog lên56. PATCH metadata giữ optional
presence, amount giữ string int64; response dùng public resource/Operation oneof.
Trip guard/worker và Finance receipt/cancel nhận bốn command tương ứng. Event
ContributionUpdated giữ schema hiện có; metadata fanout có event_id riêng và cùng
aggregate_version. Không đổi export enum, event REVERSED hoặc migration tại mốc này.

API077 bổ sung `ListFundTransactions` cho ApiGateway từ nhánh sổ quỹ. Sau khi
kết hợp API070–084 và hai RPC chứng từ API105/106, catalog có 59 RPC. Request có
actor_user_id/fund_id và optional limit/cursor; response items/next_cursor.
`LedgerEntryView` có fund_id và giữ sequence int64 dạng chuỗi qua loader/JSON,
nullable source IDs/actor/reason. Finance kiểm quyền hiện hành ở mọi trang;
`LedgerEntry` của export giữ nguyên. Xem phần API077 trong [Finance](finance-fund-setup.md).

## Quyết định biểu diễn

| Nội dung                             | Biểu diễn trong mã                               | Nguồn/quyết định                                                        |
| ------------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------- |
| 123 RPC                              | `packages/contracts/proto/wolfari/<service>/v1`  | Finance API070–125/API162 + receipt/verifier/handover, Notification API126–131, Price Watch API133–139 |
| Context, snapshot, receipt, proposal | Protobuf message có kiểu cụ thể                  | Cụ thể hóa projection ở mục 6; không dùng JSON tự do                    |
| ID, Money                            | `string`                                         | Tránh mất chính xác và thống nhất UUID trong DDL/V001                   |
| Thời điểm                            | `google.protobuf.Timestamp`                      | Quyết định contract; loader giữ `seconds` dạng chuỗi                    |
| Ngày lịch                            | chuỗi `YYYY-MM-DD`                               | Không gắn múi giờ giả cho ngày lịch                                     |
| Enum                                 | `UNSPECIFIED=0`                                  | Tương thích Protobuf; validator nghiệp vụ từ chối giá trị chưa xác định |
| 19 event                             | JSON UTF-8, JSON Schema draft-07                 | Mục 7 của DDL/API/Event v1.1                                            |
| Envelope actor                       | đúng một trong `actor_user_id`, `system_actor`   | Bất biến actor của đặc tả                                               |
| Correlation ID                       | UUID hợp lệ; đầu vào sai được thay bằng UUID mới | Đồng bộ HTTP, event và cột UUID trong V001                              |
| `GetProfiles.display_name`           | giữ nguyên tên RPC                               | Identity đợt 1 ánh xạ từ `users.full_name`                              |
| Export result ID                     | UUIDv5 từ `job_id:attempt_id:event_type`         | Bảo đảm retry cùng attempt/type tạo cùng ID                             |

## gRPC

Catalog tích hợp có 111 RPC: Identity 4, Trip 29, Finance 61, Travel 4 và Automation 13. Automation vừa là caller của Trip/Identity vừa cung cấp `AutomationService` cho Gateway ở Notification I1 và Price Watch H1; worker H2 và alert H3 dùng lại API139. Catalog tại `catalog/rpc-v1.json` ghi caller, deadline và nguồn cho từng RPC. Invitations thêm 7 RPC Gateway, Identity resolver chỉ cho Trip và ACK delivery chỉ cho Automation; `GetInvitationDelivery` giữ request/response tương thích, bổ sung expected version và recipient user ID optional.

API087–089 thêm `ReportContributionTransfer`, `ConfirmContributionReceived`,
`RejectContributionTransfer`, chỉ ApiGateway, response Contribution/Operation.
Trip guard/recovery và Finance receipt/cancel mở đúng ba command thủ công;
Finance kiểm Self/Holder. Event ContributionUpdated giữ schema hiện có.
Xem [thu thủ công](finance-manual-contributions.md).

Bốn RPC Trip core dùng projection `Trip` có kiểu cụ thể. `CreateTrip`, `UpdateTrip` và `UpdatePlanPolicy` mang `operation_id` cùng `actor_user_id`; Gateway ánh xạ khóa chống lặp HTTP sang `operation_id`. PATCH giữ riêng ba trạng thái không truyền, gán chuỗi và xóa bằng `StringPatch` có `oneof`.

`GetAccessContext` trả membership, policy, trạng thái Trip, ba revision và các cờ quyền whitelist. RPC này chỉ cho Finance, Travel và Automation. API Gateway dùng `UpdatePlanPolicy`; không có REST route công khai cho access context.

Sáu RPC Notification ánh xạ API126–131: đọc/ghi preference, đăng ký/xóa device, đọc inbox và đánh dấu đã đọc. Device response không có token; optional boolean giữ presence cho full replacement và filter `unread=false`. Bảy RPC Price Watch ánh xạ API133–139: tạo/list/cập nhật/pause/resume/stop watch và đọc observation. Create có khóa chống lặp riêng, các mutation còn lại dùng version lạc quan. Contract tách request/response theo từng RPC để tuân Buf STANDARD; response chỉ chứa projection whitelist.

Loader chung dùng `keepCase=true`, `longs=String`, `defaults=false`, `arrays=false`, `objects=false`, `oneofs=true`. Cấu hình này giữ `snake_case`, không làm mất optional presence và khớp mã ts-proto sinh với `snakeToCamel=false`, `forceLong=string`, `useDate=false`.

Metadata bắt buộc theo quy ước runtime cho mọi RPC đã bật:

- `x-correlation-id`: UUID xuyên suốt request;
- `x-caller-service`: tên caller khai báo, phải được lớp vận chuyển xác thực;
- deadline mặc định 2 giây; `GetRoute` và `GetWeather` tối đa 10 giây; không vượt ngân sách còn lại của request.

Timeout sau khi command đã được nhận không chứng minh command thất bại. Fund setup
và API078 có HTTP202/operation polling, receipt và worker recovery. Client giữ nguyên
key/payload để retry; polling dùng GET /api/v1/operations/{operation_id}. Nếu chưa
biết Begin đã được nhận, có thể trả503; không suy ra chưa có mutation. Các handler
chưa triển khai không được suy là có runtime chỉ vì catalog đã khai báo.

## Event và topology

Publisher phải qua schema chặt và kiểm tra bất biến producer, aggregate, version, ID giữa envelope/payload. Password, access/refresh token, secret, signature, raw callback và one-time link bị cấm. `AccountEmailRequested` chỉ mang `token_id`; Automation lấy dữ liệu giao hàng qua RPC Identity.

Consumer chấp nhận field optional bổ sung trong cùng version, nhưng vẫn từ chối thiếu field bắt buộc, sai kiểu, event lạ hoặc version lạ. Hai trường hợp lạ có mã lỗi riêng để runtime chuyển DLQ; package không tự thao tác queue.

`HolderHandoverRequested` dùng `schema_version=2`, schema và catalog riêng trong
`events-v2.schema.json` / `events-v2.json`. Union v1 giữ nguyên 19 event đã phát hành;
các producer cũ tiếp tục phát version 1. Validator chọn đúng cặp event/version,
không chấp nhận handover version 1 hoặc tự nâng các event cũ lên version 2.
`HolderHandoverUpdated` dùng `schema_version=3` (`events-v3.schema.json` / `events-v3.json`,
vì không được thêm event vào version đã phát hành), báo tiến độ bàn giao (`step`: `ACCEPTED`, `SIDE_CONFIRMED`,
`DISPUTED`, `COMPLETED`, `CANCELLED`) kèm `handover_version`; tổng cộng có 21 event.
`WolfariEventV1` giữ nguyên; `WolfariEvent` bao gồm v1 và hai event handover v2, v3.
Exchange `wolfari.events.v1` là version của topology, tiếp tục định tuyến theo
event type; queue Finance hiện có nhận handover v2. Triển khai contracts và
Automation hỗ trợ v2 trước khi bật producer handover; consumer cũ phải từ chối
event/version chưa biết vào DLQ.

Topology metadata dùng exchange topic durable `wolfari.events.v1`, message persistent, mandatory và publisher confirm. Automation nhận 15 event: 2 event invitation ở queue riêng, 8 binding ở general queue và 5 lifecycle binding ở queue Price Watch chuyên biệt. Export Worker nhận `GenerateExport`, Trip nhận ba kết quả export. Retry metadata là 10 giây, 30 giây, 2 phút, 5 phút và 15 phút.

Consumer Price Watch chỉ nhận `MemberLeft`, `MemberRemoved`, `TripArchived`, `TripDeleted`, `TripReopened`. Việc tách queue ngăn consumer nghiệp vụ khác lấy và ACK nhầm lifecycle event. Consumer vẫn validate envelope v1, ghi inbox cùng effect, xử lý revision cũ/duplicate và chỉ ACK sau commit.

Worker phải giữ `aggregate_version` của `GenerateExport` cho mọi result trong cùng attempt. Trip không được loại terminal result chỉ vì cùng version với progress. `ExportFailed.retryable` cố định `false` trong catalog v1 hiện hành.

The terminal inbox extension moves ClosureCancelled/FinanceClosed to that same dedicated queue without changing their payloads. All five Finance bindings now serve the in-app consumer. Durable terminal inbox rows and a Fund transaction lock prevent late/in-flight notice creation for cancelled closures or closed Funds. Automation V006 adds a partial index and becomes required for readiness; no table, RPC or event type is added. Existing history remains visible subject to Self authorization. Reminder scheduling/cancellation, external delivery, retention and mixed-version rollout are not completed by this extension.

## Tương thích và bàn giao runtime

Buf kiểm tra breaking Protobuf ở mức `FILE`. Event v1 chỉ cho phép thêm field payload optional; xóa field/event, thêm required, đổi kiểu/required hoặc thu hẹp enum đều thất bại. Mã sinh được commit và `contracts:check` xác minh tái lập trong thư mục tạm.
Gate tương thích kiểm tra từng schema version đã có trong nhánh gốc; thêm event
vào closed union hiện có vẫn thất bại. Event mới dùng schema version mới.

Identity đợt 1 có service secret local, deadline, publisher confirm/mandatory,
inbox/outbox, retry và DLQ cho AccountEmailRequested. Trip có core, Plan,
invitations và lifecycle; Finance Begin/Complete/polling và receipt/cancel hiện
hỗ trợ các lệnh Finance API070–125. Finance ExecuteTripOperation đã có phần nghĩa vụ membership;
export/automation context và các nghiệp vụ chưa nêu vẫn cần triển khai riêng.
Automation đã xử lý AccountEmailRequested, MemberInvited và MemberJoined; ghi
outbox ContributionRequested chưa đồng nghĩa notification/reminder đã chạy.
Trip dùng secret riêng cho Gateway, Finance, Travel và Automation theo catalog.
TLS/mTLS production, service identity và observability đầy đủ còn ngoài phạm vi.
Không giữ transaction database mở trong lúc gọi RPC hoặc publish message.

API105/106 add UploadFinanceReceipt and DownloadFinanceReceipt (ApiGateway only), 30s deadline, bounded bytes payload and dedicated 12MiB file-client limits. Existing business client limits remain unchanged. See finance-receipts.md.

## Payment instruction API086

API086 adds Finance `GetPaymentInstruction` (Gateway only, 2000ms) and optional `finance_closure_locked` on Trip GetAccessContextResponse. Missing closure observation fails closed for this new reader; existing readers retain their semantics. At that milestone the catalog had 63 RPC. No event or migration change. See [payment instructions](finance-payment-instructions.md).

## Contribution reversal API085

API085 adds Finance `ReverseContribution` for ApiGateway, taking operation/actor/
contribution IDs, reason and the expected contribution/Finance versions. Response
is the existing ContributionView/Operation oneof. Trip guard/recovery and Finance
receipt/cancel add `REVERSE_CONTRIBUTION`. Expense API096–101 adds six Gateway-only
Finance RPCs and five durable command scopes. Catalog now has 70 RPC: Identity 4,
Trip 29, Finance 33 and Travel 4 at that milestone. `ContributionUpdated` schema v1 widens its status
enum with REVERSED; no new event type, schema version or database migration is
introduced. See [contribution reversal](finance-contribution-reversal.md).

## Expense settlement API102–104

API102–104 add Finance `ConfirmExpense`, `RejectExpense` and `ReverseExpense` for
ApiGateway. Confirm takes authoritative paid time/method and creates one EXPENSE OUT;
reject takes a reason and creates no ledger entry; reverse takes a reason and creates
one REVERSAL IN linked to the original OUT. Trip guard/recovery and Finance
receipt/cancel add the three matching durable command scopes. Catalog now has 73 RPC:
Identity 4, Trip 29, Finance 36 and Travel 4. The existing `ExpenseView`/Operation
oneof is reused. No event type, schema version or database migration is added. See
[expenses](finance-expenses.md).

## Financial Notes API107–110

Financial Notes add four Gateway-only Finance RPCs: list, create, update and delete.
The catalog now has 77 RPC: Identity 4, Trip 29, Finance 40 and Travel 4. Note writes
use the shared durable operation protocol and do not publish an event. See
[Financial Notes](finance-notes.md).

## Refund API111–119

Refund thêm chín Finance RPC chỉ dành cho ApiGateway: list, create, Holder report-paid,
người nhận confirm-received/confirm-nonreceipt, Owner cancel và chuỗi request/consent/reverse.
Tám writer dùng durable Trip operation scopes và response `RefundView`/Operation oneof.
Confirm-received tạo một `REFUND OUT`; reverse tạo một `REVERSAL IN` liên kết ledger gốc.
Không thêm event, schema version hoặc migration. Xem [Refunds](finance-refunds.md).

## Finance Closure API120–125

Closure thêm sáu Finance RPC chỉ dành cho ApiGateway: create, list, get, self-confirm,
Owner cancel và Owner remind. Bốn writer dùng durable Trip operation với closure effect
được lưu trong receipt: create đặt `closure_lock_id`, confirm cuối hoặc cancel gỡ đúng lock;
recovery hoàn tất effect nếu response Complete bị mất. `ClosureView` mang snapshot JSON
canonical, SHA-256 và confirmation projection; Gateway parse snapshot thành object an toàn.

Contract dùng bảng/cột V001 và ba event v1 `ClosureRequested`, `ClosureCancelled`,
`FinanceClosed`, không thêm migration hay event type. Reminder tạo durable outbox signal,
chưa phải xác nhận notification đã giao. Xem [Finance Closure](finance-closures.md) và
[OpenAPI120–125](../api/finance-closures.openapi.json).

## Payment Sandbox API090–095

Payment Sandbox thêm sáu Finance RPC chỉ dành cho ApiGateway: tạo và đọc payment attempt,
yêu cầu đối soát, nhận MoMo IPN, liệt kê ngoại lệ theo Fund và xử lý ngoại lệ. Ba writer
do người dùng khởi tạo dùng durable Trip operation; IPN là server-to-server và chỉ được ACK
sau khi receipt đã lưu bền vững. `PaymentAttemptView` và `PaymentExceptionView` là projection
an toàn, không chứa destination snapshot, provider payload, chữ ký hoặc secret.

Contract dùng các bảng V001 hiện có và không thêm event type hay migration. Thành công từ
IPN/query hội tụ vào một transaction xác nhận contribution và append đúng một ledger IN;
trạng thái chưa chắc chắn được giữ để đối soát. Xem [Payment Sandbox](finance-payments.md)
và [OpenAPI090–095](../api/finance-payments.openapi.json).

## Integration checkpoint: 25 October 2026

The Finance and Price Watch/Notification branches are combined locally. The 114-RPC catalog describes contracts; it does not prove that every declared handler, event consumer or production provider is implemented. Finance.GetAutomationContext now has an Automation-only read handler with a documented [source-purpose convention](finance-automation-context.md). Finance has a default-disabled [outbox relay](finance-outbox.md) for its five existing events. ExportSnapshot and downstream notification delivery still require separate work. Integration verification is recorded separately from historical per-branch results.

## Notification account eligibility prerequisite

Identity.GetNotificationEligibility adds one Automation-only read, bringing the catalog to 112 RPCs. It returns only normalized requested user IDs and current eligibility booleans; the existing GetProfiles and GetInvitationIdentity caller lists remain unchanged. The new method is an additive implementation convention for FR-AU01 recipient validation, not a previously implemented source-specification RPC. See [rules, verification and consumer boundaries](notification-account-eligibility.md). No notification delivery, event or database schema is added.

Holder review inbox adds optional int32 source_revision=5 to Finance.GetAutomationContextResponse. Only CONTRIBUTION_REVIEW populates it from the existing contribution.version; other purposes omit it. Automation requires this revision and rechecks it before deduplicating a notice by contribution/revision/current Holder. Request metadata edits keep the contribution revision, while rejection followed by a fresh report advances it. No RPC method, event payload or migration is added. Deploy the Finance field before enabling the new ContributionUpdated binding; older consumers must be drained/replaced. See [Finance inbox](finance-notification-inbox.md) for retry and scope limitations.


Finance.ListFundHistory adds the Gateway-only read for API162 (114 RPCs total). It projects current-member audit metadata with microsecond pagination and no raw audit details. See [Finance history](finance-history.md); Finance V003 adds its index and readiness gate. Existing events remain unchanged.

## Finance integration gaps: 12 November 2026

Nine additive Finance RPCs bring the catalog to 123; events stay at 19. `DownloadExpenseReceipt` is a Gateway-only expense-scoped receipt read (30 s deadline) that never exposes the storage key. `AssignRefundVerifier` lets the Owner name an independent verifier for a refund paid to the Owner/Holder; `RefundView` gains optional `reversal_reason` and verifier/confirmation fields 16–22. `ListHolderHandovers`, `GetHolderHandover`, `CreateHolderHandover`, `AcceptHolderHandover`, `RefreshHolderHandover`, `ConfirmHolderHandover` and `CancelHolderHandover` implement the two-party [Holder handover](finance-holder-handover.md); `ConfirmContributionReceivedRequest` and `ResolvePaymentExceptionRequest` gain the optional `previous_holder_transfer_confirmed` flag for money that reached the former Holder. Finance V004 (verifier columns) and V005 (`fund_holder_handovers`) extend the readiness gate. REST contracts: [expenses](../api/finance-expenses.openapi.json), [refunds](../api/finance-refunds.openapi.json) and [holder handovers](../api/finance-handovers.openapi.json). These contracts describe the backend; Web/mobile integration and SRS baseline reconciliation (v1.2 versus v2.3 QD09) remain separate decisions.

## VietQR thật và danh mục ngân hàng: 12 November 2026

`PaymentInstruction` gains `bank_name` (12), `qr_payload` (13) and `qr_svg` (14); `qr_url` (9) stays for wire compatibility and is always empty because no outside image provider is used. `environment` is `LIVE`. No RPC, event or migration changes; the NAPAS payload builder/reader and the bank directory live in `@wolfari/common` and are served by the Gateway at `GET /api/v1/finance/banks` (REST inventory 121 entries). See [payment instructions](finance-payment-instructions.md).

## Bank transfer webhook: 12 November 2026

`Finance.ReceiveBankTransfer` (Gateway-only, after provider signature verification) and `Finance.ListBankTransfers` (Owner/Holder read) bring the catalog to 125 RPCs; events unchanged. Finance V006 adds `bank_transfer_receipts`. REST: `POST /api/v1/webhooks/bank/sepay`, `GET /api/v1/funds/{fundId}/bank-transfers` ([OpenAPI](../api/finance-bank-transfers.openapi.json)). See [bank transfers](finance-bank-transfers.md).

## Dress code writes: 16 November 2026

`Trip.CreateDressCode`, `Trip.UpdateDressCode` and `Trip.DeleteDressCode` (Gateway-only, API051–053) bring the catalog to 128 RPCs; `PlanUpdated` already carried `DRESS_CODE` changes, so events and migrations are unchanged. REST adds `GET|POST /api/v1/trips/{trip_id}/dress-codes` and `PATCH|DELETE /api/v1/trips/{trip_id}/dress-codes/{dress_code_id}`; the Plan response gains `capabilities.dress_codes_write`. See [trip-dress-codes.md](trip-dress-codes.md).

## Handover dispute and transfer evidence: 28 December 2026

`Finance.DisputeHolderHandover` and `Finance.DownloadContributionEvidence` (Gateway-only) bring the catalog to 181 RPCs. `HolderHandoverSnapshot` gains optional `cash_to_hand_over`, `reported_refund_amount` and `reported_contribution_amount` (12–14), `HolderHandoverView` gains optional `confirmation_outstanding` (20) and `ContributionView` gains optional `transfer_evidence_available` (25). No Finance or Trip migration. A 409 from the Trip guard now carries `OPERATION_IN_PROGRESS`, `OPERATION_NEEDS_REVIEW`, `TRIP_ARCHIVED` or `CLOSURE_PENDING` in `error.details.reason`. See [Holder handover](finance-holder-handover.md).
