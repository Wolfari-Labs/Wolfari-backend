# Traceability — yêu cầu, phase và bằng chứng

Nguồn quyết định: MASTER_STRATEGY 1.0 và FR/AC trong các tài liệu dự án. Bảng này là chỉ mục nghiệm thu, không thay toàn bộ semantics ở master. IDs `E2-xx` được định nghĩa chi tiết trong phase 2; phase 3 kiểm lại relevance tại candidate cuối và bổ sung live/load/ops evidence.

| Requirement / quyết định | Phase thực hiện | Bằng chứng tối thiểu |
|---|---|---|
| FR-TI01: route theo coordinates/mode, source/fetched_at/stale/missing | P1 adapter/evidence, P2 mapping | Directed/null/mode tests, E2-06/08, provider smoke |
| FR-TI01: provider lỗi vẫn đọc/sửa Plan; mock có nhãn | P2 fallback, P3 failure | E2-28 + G3-OPS, test live khác mock |
| FR-DS01: Member xem/yêu cầu, chỉ Editor Apply | P2 | E2-18, current access cả replay |
| FR-DS01: Preview/Ignore không ghi Plan | P2 | Before/after DB/version/event assertions |
| FR-DS01: recommendation ID/version/hash/source/rule/time/TTL30 phút | P1 contract, P2 | Contract schema + E2-19 |
| FR-DS01: server-stored proposal, selected-only atomic Apply | P2 | E2-14/15/17/22/32, không tin payload client |
| FR-DS01: v10→v11 conflict | P2 | E2-19, real PG race |
| FR-DS01: retry không nhân đôi | P2 | E2-20/21/23/24, idempotency uniqueness/receipt |
| FR-DS02: chỉ selected occurrences, không thêm/giấu điểm | P1 identity, P2 | E2-09/10/32 + property accountability |
| FR-DS02: giữ fixed activities và ngày/khu vực | P2 | E2-04/11/15/17 |
| FR-DS02: route/opening/window/duration cùng được xét | P1 facts, P2 evaluator | E2-01/02/03/05/06/07 |
| FR-DS02: nearest-feasible + heuristic cải thiện có lý do | P2 | Positive reorder, trace values, baseline objective/cutoff |
| FR-DS02: không xếp hết trả unplaced/reason | P2 | E2-07/10/11/13, không silent drop |
| AC-DS02: đến sau đóng không thuộc phương án khả thi | P2 | E2-01/02, independent verifier |
| AC-DS02: hours thiếu “chưa xác minh”, không24/7 | P1 status, P2 | E2-07 và live conditional G3-RUNTIME |
| AC-DS02: reorder không tự đổi giờ; giờ mới cần chọn rõ | P2 | E2-14/16/17, diff/read-back |
| FR-DS04: interval [start,end), mọi overlap | P2 | E2-25, nested/cross-date/touching |
| AC-DS04: khoảng10 phút/route45 phút báo thiếu35 | P2 | E2-26 |
| FR-DS04: route thiếu không kết luận khả thi | P2 | E2-27/28, unchecked legs |
| FR-DS04: advisory, valid schedule vẫn lưu, không auto move | P2 | E2-26/28, draft/save API assertions |
| Draft thay đổi phải kiểm lại; pagination không trộn evidence | P2 | E2-29/30,500 intervals, TTL10 phút |
| Full eligible catalog sáu vùng, không pilot | P1/P3 | Full source disposition và per-region reports, G3-DATA |
| Preserve ngoài scope/null-region và freshness | P1/P3 | Semantic checksums toàn baseline IDs, source/media mapping |
| Snapshot activation CAS và bootstrap null đúng | P1/P3 | A→B/candidate-from-A race, unknown DB read không là null |
| Legacy/user override giữ nguyên, region fallback đúng | P1/P2 | Migration/metadata-chain tests, E2-10 và old rows |
| Duration estimate có policy/version; không ghi thành fact | P1/P2 | Policy tests đủ taxonomy, E2-07/16/17 |
| Unplaced timed occurrence giữ reservation | P2 | E2-11/17, exact resulting Plan assessment |
| Cross-day groups, subset Apply/global positions | P2 | E2-14/15, candidate→activity mapping |
| NO_CHANGE terminal/idempotent, không event giả | P2 | E2-23/24 |
| Không phình matrix toàn catalog/DS04all-pairs | P1/P2/P3 | Payload/adapter call assertions + G3-LOAD |
| Caps/budgets/queue/cancel/host timezone | P2/P3 | E2-03/13/29, G3-LOAD measurement |
| ALL packing/dress và manual reorder cũ không đổi | P2/P3 | E2-31 + relevant legacy suites |
| Six-region real API/provider flow không rỗng | P3 | G3-RUNTIME,≥2nodes/≥1leg/vùng, live vs fixture rõ |
| Jobs hữu hạn/resume/rollback/Planpreservation | P1/P3 | Interrupted chunk test, G3-OPS, recovery receipts |

## Ranh giới với các chức năng 5.4 khác

P1/P2 thực hiện những phụ thuộc FR-TI01 và FR-DS01 cần để DS02/DS04 hoạt động. FR-DS03 packing/dress code đã có là regression boundary; không mở một phase xây lại module này. Weather không được bịa hoặc tự ghi Plan; công việc mới không được làm mất các cảnh báo/source metadata đã có.

## Cách ghi evidence

Mỗi case đã chạy liên kết tới run/report thật trong EVIDENCE_INDEX, ghi test input/code/data/profile versions và các assertion. Không dùng bảng traceability chưa điền report như bằng chứng PASS. Một case có thể được chứng minh bởi nhiều tests; một report có thể bao phủ nhiều requirements nếu nêu rõ.

## Context lịch sử

`ORIGINAL_REPO_CONTEXT.md` được copy nguyên văn từ file người dùng cung cấp. Counts, PASS và phương án cũ trong đó được đọc như historical/reporting context. Những quyết định người dùng đã cập nhật — full sáu vùng, bỏ pilot, agents thực hiện, master mới — có hiệu lực cho implementation này. Không lấy một đoạn context cũ để khôi phục hướng đã được thay thế.
