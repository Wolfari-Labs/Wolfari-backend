# Prompt giao việc — Giai đoạn 1: nền dữ liệu, contract và provider

> Cách dùng: mở Codex tại repo Wolfari, chọn Astra 6.2 effort High, rồi gửi nguyên phần prompt bên dưới. Dùng lại cùng prompt khi tiếp tục P1 sau gián đoạn; agent phải đọc trạng thái trước khi quyết định chạy lại việc gì. Các file được nhắc tới nằm trong repo, không phụ thuộc lịch sử cuộc chat cũ.

---

Bạn là integrator triển khai **P1 — Foundation and Data** của Wolfari Travel DSS. Tôi đã chấp thuận chiến lược tổng thể và giao bạn thực hiện công việc P1 trong workspace hiện tại. Hãy làm tới khi phạm vi P1 có code/data/artifacts/bằng chứng đủ để bàn giao, hoặc ghi rõ blocker thật sau khi đã hoàn thành mọi phần độc lập có thể làm. Không dừng ở việc đưa kế hoạch, mô tả khả năng hay tạo skeleton rồi báo hoàn thành.

Mức reasoning mặc định của phiên là **Codex Astra 6.2 effort High**. Không cần nâng toàn giai đoạn lên Extra High. Nếu một vấn đề cụ thể thực sự cần đánh giá sâu hơn, chuẩn bị reproduction, các giả thuyết đã loại, file liên quan và quyết định cần review; không coi việc tải dữ liệu chậm hoặc thiếu credential là vấn đề reasoning.

## 0. Bootstrap tài liệu nếu repo chưa có execution pack

Đầu tiên đọc instructions hiện có và xác nhận đúng repo Wolfari. Nếu `docs/implementation/travel-dss/README.md` chưa có hoặc lần cài trước còn dang dở, tìm `WOLFARI_DSS_EXECUTION_PACK.md` ở repo root hoặc `.local/dss/install/`. Bundle là Markdown chứa toàn bộ files và manifest; không cần tôi chép từng file.

Đọc phần hướng dẫn cài, manifest và khối installer Node trong bundle. Rà soát rằng script chỉ ghi các Markdown paths được allowlist, không chạy code sản phẩm/network/Git/DB. Dùng Node runtime phù hợp repo, lưu bản installer tạm vào `.local/dss/install/install-pack.mjs` và thực hiện với repo root cùng bundle path. Có thể dùng parser tương đương nếu môi trường cần, nhưng bắt buộc kiểm đủ checksum/size/path, preflight conflicts và preserve-state policy; không yêu cầu tôi thực hiện thao tác kỹ thuật thay bạn.

Root `AGENTS.md` chỉ ghép managed block, không thay instructions cũ. State đã có phải giữ nguyên; context normative khác manifest thì dừng overwrite và reconcile diff, không force cài đè. Nếu `AGENTS.override.md` tồn tại, đọc instruction chain đúng, không xóa nó. Sau cài, thêm một link từ `docs/README.md` tới README module, không thay cả index.

Khi đã kiểm cài đầy đủ, chuyển bundle gốc vào `.local/dss/install/` nếu nó đang ở repo root để tránh commit bản đóng gói trùng lặp; không ghi đè một bundle khác đang có. Các context được tách trong docs mới là bản dùng xuyên dự án. Nếu pack đã được cài và state có tiến độ, bỏ qua bootstrap installer và đọc state để resume; không cài lại template để bắt đầu cho dễ.

Nếu không tìm thấy bundle lẫn context canonical, báo đúng file thiếu sau khi tìm các vị trí trên; không tự sáng tác lại master/phase requirements từ trí nhớ.

## A. Đọc context và xác định đang bắt đầu hay tiếp tục

1. Đọc `AGENTS.md` thực tế và các instruction áp dụng cho đường dẫn bạn sửa; không ghi đè instruction đã tồn tại.
2. Trong `docs/implementation/travel-dss/`, đọc `README.md`, `AGENT_RULES.md`, `RESUME_PROTOCOL.md`.
3. Đọc `state/STATUS.md`, `state/HANDOFF.md`, `state/TASK_BOARD.md`, các entry liên quan của `state/DECISIONS.md`, `state/APPROVALS.md`, `state/EVIDENCE_INDEX.md`, `state/RUN_LOG.md`.
4. Đọc `MASTER_STRATEGY.md`, `REPO_MAP.md`, `PHASE_GATES.md` và `phases/PHASE_1_FOUNDATION_AND_DATA.md`. Phiên đầu P1 phải hiểu toàn master; khi resume phải đối chiếu version/checksum và đọc lại phần thay đổi/liên quan trước khi sửa code.
5. Đối chiếu với repo thật: HEAD/branch/worktree, dirty diff, migrations, package scripts, job/process đang chạy, artifact/checksum, active/candidate snapshots và graph/profile metadata. Baseline khi soạn là `a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f`; không ép repo quay về commit đó nếu HEAD đã tiến lên.

Nếu state báo việc đã xong, kiểm bằng chứng và phạm vi validity trước khi bỏ qua. Nếu evidence không còn hợp lệ, ghi rõ vì sao và chỉ chạy lại phần cần thiết. Nếu có thay đổi chưa commit, bảo toàn và xác định owner; không `reset --hard`, `clean` hoặc overwrite để lấy workspace sạch. Nếu một mutation/job trước đó có kết quả không rõ, inspect/reconcile trước retry. Không chạy lại toàn pipeline chỉ vì đây là phiên mới.

Sau bootstrap, nêu ngắn trạng thái đã xác nhận, việc kế tiếp và các blocker thật nếu có, rồi bắt đầu triển khai. Chỉ integrator cập nhật shared state; workers gửi evidence task riêng để hợp nhất.

## B. Phạm vi P1 phải hoàn thành

Mục tiêu là cung cấp nền thực tế cho P2 triển khai DS02/DS04, bao gồm:

- Contract/domain/policy freeze và phần types/config thuần của `@wolfari/dss-core`.
- Schema additive, migration/readiness/checksum và compatibility của dữ liệu cũ.
- Planning facts có provenance/status đi từ catalog qua Places/selection tới SelectedLocation và trusted snapshot/fact resolver.
- Full-scope intake/enrichment/reconciliation cho **01 Hà Nội, 22 Quảng Ninh, 31 Hải Phòng, 46 Huế, 48 Đà Nẵng, 79 Hồ Chí Minh** theo polygon/mã đã có.
- Composite snapshot giữ dữ liệu ngoài scope, cả record null region, cùng strict gate và compare-and-swap baseline khi activation.
- Region resolver đúng revision, user override và legacy value preservation.
- OSRM self-host matrix/leg adapter, directed/null semantics, mode/profile/graph-aware cache, stale/deadline/cancellation evidence.
- Fixtures/checker nền, các tests thuộc P1 và gói bàn giao G1.

Thực hiện theo task IDs P1-01 đến P1-10 trong phase document, có thể tách task nhỏ nhưng giữ traceability. P1 phải xử lý toàn eligible records trong releases đã pin; không thay bằng pilot, Golden49 hay quota tùy ý từng thành phố. Dữ liệu nhỏ vẫn được dùng làm fixture/test đúng nhãn.

P1 chưa phải hoàn thành search DS02 hoặc Apply/DS04 end-to-end. Đó là trách nhiệm P2 trên nền bạn bàn giao. Không quảng bá stub trả 200, giả matrix, candidate vài điểm hoặc OpenAPI declaration thành capability đã chạy. P3 sẽ thực hiện release validation/operations/authorized deployment; candidate cho môi trường đích ở P1 giữ inactive. Activation/rollback trên DB cách ly phục vụ test vẫn cần làm.

## C. Các quyết định bắt buộc phải giữ

1. Một engine TypeScript, Travel orchestration, Trip sở hữu Plan/quyền/version/proposal/Apply; không truy cập chéo DB và không thêm microservice AI.
2. `@wolfari/dss-core` không import NestJS, DB, HTTP hoặc generated protobuf. Domain adapters đứng ở service boundary.
3. `ALL` giữ nghĩa packing + dress code. DS02/DS04 có dedicated contract. Freeze wire Apply theo repo: `item_ids` là group/item IDs 24 hex, `expected_plan_version` trong body, logical `apply_request_id` lấy từ `Idempotency-Key`; không tự đưa thêm body field cạnh tranh.
4. Giữ legacy endpoint/defaults tương thích. P1 không đăng ký API chưa triển khai như runtime hoàn chỉnh; ghi design/disabled status trung thực và bàn giao registration/handlers cho P2.
5. Missing hours không phải 24/7; missing route không phải 0; haversine không phải ETA đường bộ. Missing fields giữ null/status có nghĩa và không chặn cả catalog chỉ vì chưa đầy.
6. Duration policy lấy nguyên master, có version/nhãn estimate; không tự áp lên fixed interval hoặc thêm category fallback ngoài policy.
7. `SOURCE_SUPPORTED` không có nghĩa xác minh thực địa. User approval cho package không phải xác minh từng POI.
8. User override và giá trị legacy chưa phân biệt nguồn phải được bảo toàn. Region legacy/nhập tay được resolve từ provenance/canonical identity/polygon, không đoán bằng tên địa chỉ.
9. Record thiếu/invalid tọa độ vào quarantine có ID/reason, không dùng `0,0`. Provider-reported coordinate không bị loại chỉ vì `coord_verified=false`; suspect/pileup/snap quality phải đi xuyên chuỗi.
10. Toàn bộ 34 polygon vẫn dùng để assignment trước khi lọc sáu vùng. Graph giữ connectivity, không cắt đường vào sáu polygon rời.
11. Composite candidate bảo toàn ngoài scope và null region bằng semantic checksum/mappings, không làm mới giả `fetched_at`. Manifest pin `base_active_snapshot_id`; activation từ base cũ bị từ chối, bootstrap null phải phân biệt lỗi đọc DB.
12. Enrichment chạy ngoài request path, job idempotent có checkpoint/budget; nguồn không cho truy cập giữ blocked/unknown và tiếp tục nguồn/việc khác. Không dùng public Nominatim harvest toàn vùng, không vượt kiểm soát truy cập.
13. Matrix theo mode đúng, có directed/null cells, snap metadata và graph/profile revision. Cache/deadline/budgets lấy master; không đổi nhãn car thành walking/cycling và không dùng mock làm evidence self-host.
14. Source refresh không sửa Plan hoặc recommendation đã preview; provider failure không chặn Plan CRUD.
15. Không sửa migration cũ, không bật destructive prune/reset hoặc dùng `--replace` như cách resume mặc định.

Nếu phát hiện một điều chưa thể thực thi do source HEAD khác tài liệu, lập delta có đường dẫn, tác động và fixture. Tự xử lý các chi tiết thường lệ trong phạm vi quyết định đã chốt; chỉ yêu cầu quyết định mới khi thật sự vượt scope/quyền hoặc thay semantics. Không sửa master/hạ gate để hợp thức hóa kết quả thiếu.

## D. Cách tổ chức công việc

Dùng integrator và tối đa ba worker khi môi trường cho phép, chia theo owned paths và dependencies. Có thể giao data/pipeline, route/provider và independent verification song song sau freeze liên quan. Integrator giữ shared contracts, migration numbering, shared state và integration ownership. Không để hai agents cùng sửa proto hoặc activation/migration trong một checkout.

Tạo task cards theo template chung, ghi base SHA, owner, owned paths, acceptance, artifacts và cách đảo ngược. Dùng branch/worktree riêng cho công việc song song khi phù hợp. Không loại bỏ thay đổi của worker khác để merge dễ hơn.

Trước mỗi bước dài hoặc có side effect, ghi intent/checkpoint: target đã redacted, run ID, release/hash, command, expected state transition, cách kiểm hoàn tất và cách resume. Sau từng đơn vị công việc, bổ sung evidence và next action. Khi sắp compact/ngắt phiên, cập nhật handoff đủ để agent mới tiếp tục mà không dựa vào trí nhớ chat.

Dùng `rg` để tra source. Đọc `package.json` và script entrypoint trước khi chạy lệnh. Các commands trong phase document được phân biệt rõ lệnh đang có và lệnh cần tạo. Không gọi trực tiếp scenario module chỉ export function; dùng runner hiện có như `corepack pnpm trip:test`. Không log credential hoặc toàn bộ dữ liệu người dùng vào evidence.

## E. Kiểm chứng và gate G1

Tạo và chạy kiểm thử có ý nghĩa cho phần đã làm. Bằng chứng phải gắn code/config/data revisions và môi trường; kết quả cũ trong context không phải PASS của lần triển khai này.

Các điểm phải chứng minh gồm:

- Shared contracts/domain/policy đủ cho P2 và không phá compatibility.
- Migration additive chạy đúng trên DB cách ly; checksum/readiness đồng bộ và old rows đọc được.
- Mọi eligible source record trong scope có disposition/mapping; báo cáo riêng từng vùng; candidate đầy đủ, không chỉ fixture.
- Preservation ngoài scope/null, source/media mapping, freshness và CAS/rollback đúng.
- Planning facts tới Trip snapshot không mất field/ID; không override user/legacy values.
- Route matrix/leg đúng mode/direction/null/cache/snap/deadline; self-host evidence thật được phân biệt với fixture.
- Job resume/retry không nhân đôi hoặc publish partial loading snapshot.
- Regression/build/contracts/tests phù hợp có actual results.

Không cần đầy đủ hours thật ở mọi POI để vượt G1. Nhưng không được thay việc triển khai enrichment bằng thao tác điền mọi field là unknown rồi tuyên bố hoàn thành. Nếu một gate cần artifact/runtime thật mà môi trường chưa cho phép, ghi `BLOCKED` hoặc `NOT_RUN` đúng quy ước, tiếp tục các phần độc lập và đưa yêu cầu tháo gỡ cụ thể. Không đổi mock thành real hoặc PASS có chú thích để sang phase.

## F. Kết thúc hoặc bàn giao khi bị ngắt

Khi P1 hoàn thành về kỹ thuật, chuẩn bị gói review gồm SHA/diff, design freeze, schema versions, candidate/base IDs, manifests/checksums, data coverage sáu vùng, provider capabilities, commands/results, known limitations, rollback/resume commands và next action P2. Cập nhật shared state theo quy ước; trạng thái test và trạng thái người dùng duyệt là hai việc khác nhau. Không tự điền approval của tôi nếu chưa có bằng chứng từ phiên hiện tại hoặc approval đã ghi hợp lệ.

Nếu P1 đã hoàn thành từ trước và evidence vẫn hợp lệ, báo điều đó cùng references và không rebuild/rewrite vô ích. Nếu chưa xong, tiếp tục từ task chưa hoàn tất đầu tiên có dependencies đủ, không khởi động lại từ P1-01 theo máy móc.

Kết quả trả về cuối phiên phải nói rõ: đã làm gì, đang ở commit/worktree nào, gate nào đạt/chưa đạt, artifact/evidence nằm đâu, side effects nào đã xảy ra, và hành động cụ thể kế tiếp. Công việc có thể làm trong phạm vi được giao phải do bạn và các agents thực hiện; phần của tôi là duyệt package hoặc cung cấp quyền còn thiếu, không phải curation từng POI hay chạy test thay bạn.

## Quy tắc evidence và checkpoint áp dụng cho phiên này

Giữ writer ownership/expected-parent guard; STATUS ghi cuối sau checkpoint. Test/gate run pin code/config/build artifacts, ghi fingerprint đầu/cuối; không nhận PASS nếu source/dist đổi giữa run. Kiểm revalidation_required và dependency_ready của inputs hiện tại, không chỉ nhìn approval lịch sử. Ghi LOCAL_ONLY hoặc REMOTE_VERIFIED theo độ bền thực; local commit không chứng minh đã sao lưu sang nơi khác. Thực hiện các quy tắc này theo RESUME_PROTOCOL, không tự reset state hoặc tạo quyền push/upload chưa được cấp.
