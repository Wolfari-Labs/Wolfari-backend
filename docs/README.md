# Tài liệu Wolfari

Chọn hướng dẫn theo môi trường và chức năng. Các liên kết đến commit Git ghi lại kết quả ở thời điểm kiểm thử.

## Bắt đầu và vận hành

- [README repository](../README.md): cài đặt và các lệnh kiểm tra chính.
- [Cấu trúc và ranh giới repository](architecture/repository-bootstrap.md).
- [Môi trường development](architecture/development-environment.md): cấu hình, cổng, health check và xử lý lỗi.
- [Demo Web + Backend local](architecture/local-demo.md).
- [Single-host trial](../deployment/README.md) và [phát hành Backend và Web](../deployment/PAIRED_RELEASE.md).
- [Database/migration](database/README.md), [ERD](erd/), [Protobuf/event](architecture/contracts.md).

## Tài liệu hiện hành

SRS v2.4 bổ sung BR-FN05 về bàn giao thủ quỹ. Hồ sơ chốt ngày 02/10/2026 ghi nhận SRS v2.3 cùng ERD v1.2 và đặc tả API v1.1.

| Tài liệu                                                                      | Vai trò                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------ |
| [SRS v2.4](Wolfari_SRS_v2.4.docx)                                             | Yêu cầu, quyền, lifecycle và NFR/AT              |
| [ERD Database v1.2](Wolfari_ERD_Database_v1.2_ChinhThuc.docx)                 | Dữ liệu, constraints/index và ownership          |
| [DDL/API/Event v1.1](Wolfari_DDL_API_Event_Specification_v1.1_ChinhThuc.docx) | Catalog thiết kế và phạm vi handler tại mốc chốt |

[Checksum DOCX](SHA256SUMS.txt) và [baseline thiết kế](architecture/design-baseline.md). Migration thực thi nằm tại `apps/<service>/migrations`; không dùng hình ERD/DOCX thay SQL.

Xem thêm [quy tắc từ chối đóng góp](architecture/finance-contribution-requests.md#phản-hồi-từ-chối-demo-1).

## Thiết kế chức năng

### Identity, Trip và Planning

- [Identity](architecture/identity-phase1.md).
- [Web quản trị](architecture/admin-console.md): quyền Admin, khóa tài khoản, nhật ký; [OpenAPI](api/admin.openapi.json).
- [Trip core](architecture/trip-core.md), [Plan access control](architecture/trip-plan-access-control.md) và [hướng dẫn tích hợp Planning](architecture/trip-plan-access-control-handoff.md).
- [Invitations và vận hành email](architecture/trip-invitations.md).
- [Dress code writes](architecture/trip-dress-codes.md): API050–053 từ main; không đồng nghĩa Web đã có UI ghi.
- [Tìm và duyệt địa điểm](architecture/poi-search.md): phạm vi, xếp hạng tên, lớp tuyển chọn, điểm đã lưu và số đo.
- [Dresscode workflow và gợi ý màu](architecture/dresscode-recommendations.md): kiến trúc, bốn scope, bình chọn/chốt, D–W, feedback và đề xuất tích hợp Web/Mobile; [OpenAPI](api/dresscode.openapi.json).
- [Membership lifecycle](architecture/trip-member-lifecycle.md) và [runbook recovery/tích hợp](architecture/trip-member-lifecycle-handoff.md).
- [POI tầng B — Overture toàn quốc](architecture/poi-overture.md): ADR DuckDB, snapshot bật/quay lại, nguồn polygon và bảng mã 34 tỉnh.

### Finance

- [Tổng quan service](../apps/finance-service/README.md), [Fund setup](architecture/finance-fund-setup.md).
- [Contribution requests/reads/management](architecture/finance-contribution-requests.md), [manual contributions](architecture/finance-manual-contributions.md), [reversal](architecture/finance-contribution-reversal.md).
- [Payment instructions](architecture/finance-payment-instructions.md), [payments](architecture/finance-payments.md), [receipts](architecture/finance-receipts.md).
- [Holder handover](architecture/finance-holder-handover.md), [bank transfers/webhook](architecture/finance-bank-transfers.md). SePay thật chưa được nghiệm thu; không tự bật credential ở trial.
- [Expenses](architecture/finance-expenses.md), [financial notes](architecture/finance-notes.md), [refunds](architecture/finance-refunds.md).
- [Closures](architecture/finance-closures.md), [membership obligations](architecture/finance-member-lifecycle.md), [history](architecture/finance-history.md).
- [Automation context](architecture/finance-automation-context.md), [outbox](architecture/finance-outbox.md), [notification inbox](architecture/finance-notification-inbox.md).

### Automation

- [Tổng quan service](../apps/automation-service/README.md).
- [Price Watch Core/Worker/Alert](architecture/price-watch-core.md).
- [Notification self management](architecture/notification-management.md) và [account eligibility](architecture/notification-account-eligibility.md).

## API và contract

- [REST runtime inventory](api/runtime-inventory.json): tra cứu route/handler; có khai báo không có nghĩa provider/live flow đã nghiệm thu.
- Identity/Trip: [Identity](api/identity.openapi.yaml), [Trip core](api/trip-core.openapi.yaml), [Plan](api/plan.openapi.json), [Invitations](api/trip-invitations.openapi.json), [Membership](api/trip-member-lifecycle.openapi.json).
- Finance: [Fund](api/finance-fund.openapi.json), [Contributions](api/finance-contributions.openapi.json), [Payments](api/finance-payments.openapi.json), [Receipts](api/finance-receipts.openapi.json), [Expenses](api/finance-expenses.openapi.json), [Notes](api/finance-notes.openapi.json), [Refunds](api/finance-refunds.openapi.json), [Closures](api/finance-closures.openapi.json), [History](api/finance-history.openapi.json).
- Travel/Automation: [Places](api/places.openapi.json), [Travel Route](api/travel-route.openapi.json), [Price Watch](api/price-watch.openapi.yaml), [Notification](api/notification.openapi.yaml).
- [Postman Finance/Price Watch](api/finance-price-watch.postman_collection.json), [workspace contracts](../packages/contracts/README.md).
