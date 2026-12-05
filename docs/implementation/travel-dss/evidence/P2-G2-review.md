# G2 · Wolfari Travel DSS

**READY_FOR_REVIEW** · Backend FR-DS02 và FR-DS04 · Review `G2-20261206` · Git tree đã kiểm `1440196487710deee0741bfeed5a4935a3fce84e` · `integration/travel-dss-p2-p3`.

Thành viên gửi yêu cầu sắp thứ tự lượt ghé qua `POST /api/v1/trips/{trip_id}/recommendations/route-order` hoặc kiểm lịch qua `POST /api/v1/trips/{trip_id}/schedule-validation`. Trip đọc snapshot có quyền và version, Travel lấy bằng chứng và chạy search trong worker, rồi Trip lưu proposal có TTL 30 phút. Apply nhận `Idempotency-Key`, `expected_plan_version` và `item_ids` của những nhóm người dùng đã chọn. Kiểm lịch Plan hoặc draft dùng snapshot 10 phút, duy trì kiểm tra thời gian khi thiếu Travel. Cả hai endpoint trả HTTP 200 khi thành công. [OpenAPI](../../../api/travel-dss.openapi.json) · [Apply và Ignore](../../../api/recommendations.openapi.json)

## Candidate và môi trường

| Thành phần | Đã kiểm |
|---|---|
| Baseline | Candidate G1 `df7b3e4`. Tip lưu trữ `7827be9` và squash `2231034` trên main có cùng tree `fd975d7`. Đã fetch và đối chiếu ba remote refs ngày 06/12/2026. Remote P2/P3 ở baseline `a6928a6`. [Mapping và bằng chứng](../state/checkpoints/CP-20261205T145817Z-10.md) |
| Milestones P2 | `fca242e` evaluator, `b756907` DS02 search, `ea7592d` DS04, `6148d02` Travel, `d9a6132` Trip/Gateway, `ce3dd07` verifier và sửa lỗi. Milestone thứ bảy sửa tương thích Gateway và TTL của Trip, bổ sung assertions qua HTTP và lưu gói G2. |
| Contract và policy | `dss-facts-v1`, `dss-policy-v1`, `dss-duration-v1`, `dss-regions-v1`, `route-order-v1`, `dss-route-v1`, `dss-validation-v1`; Trip và Travel V008. 157 RPC, 167 mục REST. |
| Kiểm thử tích hợp | Dịch vụ Gateway, Identity, Trip, Travel, gRPC và PostgreSQL cách ly. Adapter OSRM gọi qua HTTP loopback tới provider tổng hợp có nhãn `is_mock`. Có ca dừng tiến trình Travel thật và ca thay Travel bằng fixture trả decision sai. Không sử dụng Plan của người dùng. |
| Dữ liệu kế thừa | 42 đầu vào nguồn, 4 Parquet, coverage, manifest và 26 file graph khớp hash. PostgreSQL G1 được kiểm bằng transaction read-only, rồi trả về stopped. Candidate sáu vùng `bd86c923-b63b-4d2f-89f8-7d350a05b483` complete/inactive. [Manifest](P1-DATA-MANIFEST.json) · [G1](P1-G1-review.md) |

Gói do integrator chuẩn bị để chủ dự án duyệt. Schema Trip V008 và Travel V008 được kế thừa từ G1. Hash migration, fixtures, verifier và manifest nằm trong biên nhận.

## Gate trên candidate

| Lệnh | Kết quả | Assertions |
|---|---|---|
| `corepack pnpm build` | PASS | Exit 0 |
| `corepack pnpm dss:integration:test` | PASS | 16 nhóm tích hợp |
| `corepack pnpm contracts:lint` | PASS | Exit 0 |
| `corepack pnpm contracts:check` | PASS | Generated tái lập, 167 mục REST |
| `corepack pnpm contracts:test` | PASS | 97 Vitest |
| `corepack pnpm contracts:rest` | PASS | 6 Vitest |
| `node scripts/ci-contract-breaking.mjs 2231034b63989ec34df50f8b46a3bc6d16ea9e36` | PASS | Tương thích với squash G1 |
| `corepack pnpm dss:test` | PASS | 32 node:test + 58 Vitest |
| `corepack pnpm lint` | PASS | Exit 0 |
| `corepack pnpm test` | PASS | 2818 Vitest |
| `corepack pnpm trip:test` | PASS | 53 nhóm tích hợp |

Candidate dùng HEAD `ce3dd07ba106345692058467c6daf4e0b8a0eecc` và binary diff `56322a58df691b47b79abd0d724d7c8d1c5553c2a74e1590bd54cfff032d9ca6`. Source SHA-256 `03b234066de6489d9a636f3d588928ff93fae2c133a0cba75256af189f5bfe0c`, dist SHA-256 `0533c7120662c25e3dd7589e8e88f5a64164df519538ae0d6a6e629ededd45ef`. Build tạo dist này, các lệnh gate kế tiếp giữ nguyên dist. Git diff giữa tree đã kiểm và milestone bàn giao chỉ gồm evidence và state. [Checkpoint](../state/checkpoints/CP-20261205T201729Z-24.md)

Bộ test toàn workspace trước bản sửa có 1/2.818 ca lỗi. Gateway từng trả `FUND_NOT_OPEN` trong lỗi 400 của API cũ. Bản sửa giữ `details: null` cho lỗi này và kiểm qua HTTP hai reason của DSS là `DUPLICATE_REFERENCE` và `PARTIAL_DEPENDENCY_GROUP`. Lần chạy PostgreSQL tiếp theo phát hiện Apply trả 200 khi proposal đã hết hạn theo đồng hồ DB. Trip nay kiểm TTL bằng đồng hồ PostgreSQL cho Apply và trang validation, đồng thời kiểm lại tại UPDATE cuối transaction. Các ca ở biên TTL xác nhận 409 và đúng reason. Có biên nhận cho cả hai lần lỗi.

Biên nhận có lệnh, SHA, hash source/dist trước và sau, exit code và hash raw log. Các đường dẫn raw log là tương đối với worktree chạy lệnh. [Biên nhận đã lọc](P2-G2-runs.json)

## Đối chiếu E2

| Ca | Bằng chứng và assertion |
|---|---|
| E2-01–03 | Core và verifier độc lập kiểm nhiều ca, last admission, ngoại lệ theo ngày, qua nửa đêm và so cùng instant ở hai timezone host. |
| E2-04–06 | Hai fixed interval chồng nhau vẫn được báo khi leg thiếu và có untimed barrier. Fixture cần reorder xếp đủ các lượt, kể cả lượt lặp POI. Đối chiếu witness và enumerator giới hạn 8 lượt trên fixture đủ dữ liệu. Leg có hướng phân biệt 0 và null. |
| E2-07–10 | Source hours thiếu, stale, duration policy, không có estimate, graph/profile/cache, duplicate reference. Một request hỗn hợp đủ bốn ID với lý do riêng cho ngoài vùng, chưa xác định địa bàn và thiếu tọa độ. |
| E2-11–13 | Reservation của timed activity unplaced, untimed barrier, start/end anchor thiếu hoặc chưa khai. Cutoff, cancellation, 429 + Retry-After, cap trước lọc và tổng node qua các ma trận ngày (200 nhận, 201 trả 422). |
| E2-14–17 | PostgreSQL kiểm riêng ba subset ngày, global positions, dependency xuyên nửa đêm, từ chối nửa nhóm, ORDER_ONLY bảo toàn thời gian và ORDER_AND_TIME chỉ ghi patch đã preview. |
| E2-18–21 | Member preview, 403 trước grant/sau revoke kể cả replay. Version race khi provider đang chờ, TTL tại biên, concurrent Apply cùng key, retry sau mất response, xung đột fingerprint/key. |
| E2-22–24 | Lỗi khi ghi outbox rollback mọi thay đổi; cùng key retry được. NO_CHANGE tiêu thụ proposal, giữ version và số audit/event. Replay qua preview TTL; sau mô phỏng dọn receipt hết retention, retry trả 404. |
| E2-25–28 | Mọi cặp overlap theo [start,end), touching/nested/cross-date. Route 45 phút, gap 10 phút báo thiếu 35 phút. Draft không ghi Plan, mode thiếu/thứ tự mơ hồ được giải trình. Profile chưa cấu hình và Travel dừng được kiểm riêng; manual save/read vẫn hoạt động. |
| E2-29–30 | 500 interval cùng overlap cho 124.750 cảnh báo; trang đầu 200, hai trang đầu gồm 400 cặp khác nhau, payload trang đầu dưới 128 KiB. Trang sau giữ số liệu khi nguồn thay đổi, snapshot mới nhận số liệu mới. Kiểm quyền, version, TTL và request trộn cursor với draft. |
| E2-31–32 | Suite regression xác minh packing/dress-code ALL và manual reorder. Trip từ chối toàn bộ decision gRPC thiếu duration origin. Ignore lặp lại giữ nguyên Plan. |

Verifier dùng 64 seed (1–64), lưu seed và counterexample rút gọn khi thất bại. Các nguồn kiểm nằm ở [core tests](../../../../packages/dss-core/src/engine.test.ts), [reference checker](../../../../scripts/dss/verification/reference.ts), [property fixtures](../../../../scripts/dss/verification/engine.test.mjs) và [HTTP/PostgreSQL scenarios](../../../../scripts/dss/integration/scenarios.mjs).

## Bàn giao G3

Input G3 gồm Overture `2026-10-21.0`, OSM `2026-11-21`, catalog `dss-6a04287359b8-v1` và DRIVING profile `osrm-5.27.1-mld-driving-376b3916`. Manifest ghi revision đầy đủ của catalog và ranh giới. File smoke ghi cặp tọa độ và route được kiểm ở G1. [Manifest](P1-DATA-MANIFEST.json) · [Evidence OSRM](P1-07-smoke.json)

- End-to-end Preview → Apply → đọc Plan bằng POI thật và OSRM self-host thật ở cả sáu mã `01,22,31,46,48,79` là **NOT_RUN ở G2**. Dùng canonical key/revision từng vùng và các cặp route baseline khi lập manifest G3. [Identity catalog theo vùng](P1-08-catalog-result.json) · [Cặp tọa độ và graph DRIVING](P1-07-smoke.json)
- Walking/cycling chưa có graph/profile riêng đã xác nhận. Giờ mở cửa có nguồn hỗ trợ ở 4.308/752.011 POI của candidate G1. Các ca conditional, partial và unplaced là kết quả hợp lệ khi dữ liệu thiếu. [Capabilities](../design/PROVIDER_CAPABILITIES.md)
- Kiểm tải, p95/p99, vận hành, activation/rollback, CI release và deployment thuộc G3. Kết quả hiện tại là local, source mới và raw artifacts có độ bền LOCAL_ONLY. Các mốc 750 ms/20.000 evaluations và 1 worker/16 waiter là policy đã kiểm chức năng.
- Chủ dự án duyệt G2 trước khi giao P3. Tiếp tục cùng nhánh; sau G3 mới chuẩn bị PR merge thông thường để giữ SHA milestone. [Git workflow](../GIT_WORKFLOW.md)
