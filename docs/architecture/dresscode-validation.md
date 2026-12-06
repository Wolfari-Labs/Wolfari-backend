# Dresscode — kiểm chứng backend ngày 07/12/2026

Nhánh: `feat/dresscode-recommendations`. Phạm vi thay đổi chỉ trong repository
backend. Báo cáo thiết kế đầu vào là `Bao_cao_Wolfari_Dresscode_hoan_chinh.docx`;
[ghi nhớ kiến trúc và đối chiếu yêu cầu](dresscode-recommendations.md) lưu quyết
định triển khai và đề xuất Web/Mobile.

## Các giai đoạn

| Commit                   | Kết quả                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `d7e436a`                | Contract RPC workflow, ranking và context thông báo, mã sinh và kiểm tra catalog                  |
| `648ee64`                | Palette 35 category, D–W, provenance, tổng hợp ngày và review Bradley–Terry                       |
| `ae0f836`                | Proposal, poll, decision, feedback, đồng bộ lịch trình, ảnh riêng tư và thông báo                 |
| `a4d6115`                | Kiểm tra thời điểm/múi giờ dự báo, giới hạn 4 truy vấn weather đồng thời và ánh xạ lỗi validation |
| Commit chứa tài liệu này | OpenAPI, harness nghiệm thu, migration inventory và bàn giao                                      |

## Gate đã chạy

- `corepack pnpm build`: đạt cho toàn workspace.
- `corepack pnpm lint`: đạt.
- `corepack pnpm exec vitest run --maxWorkers=2 --testTimeout=20000`: đạt 2.853 test
  trong 223 file.
- `corepack pnpm contracts:lint`: đạt.
- `corepack pnpm contracts:check`: đạt; mã sinh tái lập, catalog và REST inventory khớp.
- `corepack pnpm contracts:rest`: đạt; 176 method/path được ghi nhận, 6 test contract
  hiện có của Plan/Fund đạt.
- `node scripts/trip-integration.mjs --dresscode`: đạt 12 nhóm, sau build.

Giới hạn worker và timeout là tham số chạy trên máy Windows local, không sửa cấu
hình test của repository. Lượt mặc định chạy song song với Docker có các test sinh
khóa RSA vượt 5 giây; lượt giới hạn worker hoàn tất. Không bỏ qua test thất bại.

## Nghiệm thu thực

Harness tự tạo project Compose và port ngẫu nhiên, database/service credential và
tài khoản riêng; chạy migration thật, Gateway, Identity, Trip, Travel và Automation.
PostgreSQL, RabbitMQ và MinIO được dọn theo đúng project sau kiểm tra.

Harness bật `TRAVEL_WEATHER_MOCK=true`; dữ liệu mock không được đưa vào W nên lượt
này xác minh fallback D qua API thật. D/W với forecast còn mới được kiểm tra bằng
fixture trong unit test. Chưa nghiệm thu một lượt gọi Open-Meteo trực tiếp.

| Nhóm                   | Bằng chứng                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Migration              | Trip V008, Travel V007 và các migration cần thiết chạy trên PostgreSQL cô lập                                                 |
| Khởi động              | Gateway/Identity/Trip sẵn sàng; Travel và Automation phục vụ RPC                                                              |
| Palette                | Engine đọc palette, nguồn, evidence và model được duyệt từ PostgreSQL                                                         |
| Recommendation         | Chỉ dùng activity lưu trong Trip; hoạt động chưa có lịch được đánh dấu; replay trả cùng kết quả; model không hợp lệ trả 400   |
| Feedback               | Challenge xáo thứ tự do server tạo, receipt chống lặp, participant HMAC và snapshot nghiên cứu đã tối giản                    |
| Ảnh                    | Upload PNG, lưu JPEG riêng tư trong MinIO, member xem được, outsider bị từ chối                                               |
| Quyết định             | ACTIVITY > SESSION > DAY > TRIP; API cũ không sửa được mirror của quyết định hiện hành                                        |
| Poll                   | Option bị khóa cả ở PostgreSQL; một phiếu được đổi; người vào sau bị từ chối; người rời nhóm không được tính                  |
| Deadline và tranh chấp | Tự đóng khi truy cập sau hạn; không phiếu không chốt; hòa cần chọn rõ; hai lệnh chốt đồng thời chỉ một thành công             |
| Đổi lịch/xóa activity  | Bản chốt đi theo activity khi đổi lịch; có audit xem lại; xóa hủy poll riêng và giữ lịch sử                                   |
| Thông báo              | `PlanUpdated` đi qua queue dedicated tới inbox thật; receipt inbox và dedupe được kiểm tra; SQL transaction được thử rollback |
| Archive                | Thành viên còn quyền được đọc lịch sử; mọi mutation bị từ chối                                                                |

Unit tests bổ sung kiểm tra công thức D/W, thiếu evidence, trọng số thời lượng,
tổng hợp đều theo ngày, hard constraints, thời tiết indoor/stale/mock/ban đêm,
khác múi giờ, giới hạn đồng thời provider, quyền và idempotency, retry/ACK/DLQ,
kiểm lại source trước push, gate dữ liệu và phê duyệt model.

## Dữ liệu và giới hạn

Không chạy migration vào database development/trial hiện hữu, không huấn luyện
hoặc kích hoạt model trên dữ liệu người dùng và không thay đổi Web/Mobile.
Các thay đổi Finance, notification Finance và Trip cover đã có trước phiên làm
việc được giữ ngoài các commit dresscode.

REST inventory trong working tree cũng phản ánh fingerprint `trip-http.ts` đang
có thay đổi từ trước. Commit chỉ ghi fingerprint tương ứng source đã commit;
phần fingerprint đi cùng thay đổi chưa commit đó được giữ riêng trong working tree.
Kết quả test nêu trên là của workspace hiện tại, gồm cả các thay đổi có sẵn;
không thay cho CI của một checkout sạch hoặc nghiệm thu production.

Nguồn màu seed còn `needs_review`, URL không có trong báo cáo không được bịa.
Trọng số AHP và ngưỡng thời tiết là chính sách thử nghiệm; forecast dùng dữ liệu
ngày, không chứng minh điều kiện tại từng phút. Chưa có dữ liệu nghiên cứu đủ điều
kiện để khẳng định model học tốt hơn baseline.

Push chưa được nghiệm thu trên thiết bị Expo/native. Poll đóng bền vững khi có
request sau deadline và luôn từ chối phiếu muộn. SESSION có đầy đủ trong workflow
API; Plan/PDF cũ chưa biểu diễn scope này. Lịch chạy review model mỗi 30 ngày và
chuyển binding RabbitMQ được mô tả trong [runbook](dresscode-recommendations.md).
