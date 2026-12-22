# Đồng bộ Backend và Web-new

Mỗi thành viên dùng cùng cặp phiên bản Backend và Web-new. Chọn Node 24 và chạy Corepack từ đúng thư mục của từng kho để dùng phiên bản pnpm trong `package.json`. Giữ lockfile và dùng `corepack pnpm install --frozen-lockfile`. Sau khi hai nhánh được duyệt, ghi lại hai SHA Git cùng bộ cấu hình triển khai.

## Checklist triển khai theo nhóm

| Phụ trách | Thực hiện | Điều kiện hoàn thành |
| --- | --- | --- |
| Database | Đối chiếu SQL đã phát hành, kiểm tra cả 5 DB, thử cài mới và nâng cấp từ lịch sử cũ | Cả 5 DB trả về `OK`. Kiểm thử ngăn đổi SQL cũ, drift, chạy đồng thời, rollback và quyền truy cập đạt |
| Gateway và Trip | Đồng bộ REST, protobuf, mã sinh và danh mục API. Kiểm tra phân trang, khoảng thời gian và quyền thành viên | Các kiểm thử hợp đồng và tích hợp đạt. Đọc cảnh báo không tăng `plan_version` hoặc `export_revision` |
| Travel và vận hành | Xác thực Trip, gom các chặng cùng chiều, đặt giới hạn và kiểm thử khi OSRM chậm hoặc dừng. Kiểm tra cấu hình theo dõi giá | Cảnh báo thời gian nội tại vẫn còn khi Travel gián đoạn. Không gọi dịch vụ trả phí trong kiểm thử |
| Web-new | Kiểm tra phiên, nhiều tab, lỗi bản đồ, cảnh báo và cache theo phiên bản | Cả dev và preview đăng nhập, F5, xem ngày trùng, sửa hành lý và đăng xuất. Kiểm tra kích thước màn hình 360, 768 và 1440 px |
| Tích hợp | Chạy bộ test, kiểm tra sức khỏe, so số bản ghi, đo từng tải riêng, ghi lại giới hạn | Lưu kết quả theo môi trường. Xác nhận lại ứng dụng sau khi dọn dữ liệu thử |

## Đồng bộ dữ liệu trên máy thành viên

1. Máy mới chạy `corepack pnpm env:init`. Xem mục Price Watch bên dưới trước khi chạy nếu shell hoặc tệp cũ chứa khóa. Máy đã có cấu hình cần giữ đúng volume, URL, role và secret.
2. Chạy `corepack pnpm infra:up`, sau đó `corepack pnpm db:doctor`. Lệnh chỉ đọc và trả mã khác 0 khi còn việc cần xử lý.
3. Với `PENDING`, dùng `corepack pnpm db:migrate` rồi chạy lại `db:doctor`. Với `KNOWN_LEGACY`, làm theo [hướng dẫn sửa có kiểm soát](../database/README.md). Chạy thử với `db:repair --service trip` hoặc `db:repair --service automation`. Chỉ thêm `--apply` khi đã đối chiếu đúng DB và tác động. Một số DB Automation V007 cũ sẽ vô hiệu hóa token thiết bị khi cập nhật. Với `ERROR`, dừng và đối chiếu lịch sử, quyền và schema thực tế.
4. Chạy `corepack pnpm build`, `corepack pnpm dev` và ở cửa sổ khác chạy `corepack pnpm dev:check`. Build lại toàn bộ sau khi đổi proto để tránh dùng dịch vụ cũ với thư viện hợp đồng mới.
5. Trong Gateway đặt `WEB_ORIGIN=http://127.0.0.1:5173`. Ở Web-new chọn `VITE_DATA_MODE=api`, `VITE_API_PROXY_TARGET=http://127.0.0.1:3000`. Dùng `corepack pnpm build` rồi `corepack pnpm run preview --host 127.0.0.1 --port 5173 --strictPort`. Khi cần dev, tắt preview rồi chạy `corepack pnpm run dev`. Mở [trang đăng nhập](http://127.0.0.1:5173/login). Tài khoản mới nhận mã xác minh trong [Mailpit local](http://127.0.0.1:8025/).

Mỗi DB có lịch sử riêng. Trạng thái local chỉ mô tả cụm mà cấu hình hiện tại trỏ tới. CI so byte của SQL đã phát hành với commit gốc của PR. Bản nâng cấp đầu tiên ghi `baseline` cho các phiên bản có sẵn, vì không thể suy ra chính xác nội dung SQL đã từng chạy chỉ từ số phiên bản. Từ đó runner lưu SHA-256 của migration mới cùng lúc với bản ghi lịch sử.

## Triển khai các dịch vụ

- Chạy migration một lần bằng job của môi trường đích, xác minh readiness rồi triển khai theo thứ tự Travel → Trip → Gateway → Web-new. Không chạy sửa tự động khi replica khởi động. Mỗi dịch vụ dùng role và DB của mình. Một lần migrate qua nhiều DB không phải transaction phân tán, cần kiểm tra lại từng dịch vụ sau sự cố. Giữ phiên bản ứng dụng trước tương thích với các cột mới khi chuẩn bị rollback.
- Đặt `TRAVEL_GRPC_TARGET` là đích nội bộ phù hợp chế độ mạng triển khai. Trip và Travel dùng chung `TRIP_TRAVEL_SECRET` riêng cho cặp dịch vụ này. Không công khai cổng gRPC. Dùng cùng secret xác thực và CSRF giữa các replica cùng vai trò. Tách secret khỏi mã và khỏi biến `VITE_*`.
- Phục vụ Web và Gateway cùng origin HTTPS, chuyển nguyên đường dẫn `/api/` tới Gateway, cấu hình fallback SPA cho các trang còn lại. Đặt `WEB_ORIGIN` đúng origin trình duyệt. Giữ access token trong bộ nhớ và refresh cookie HttpOnly. Xác nhận nhiều tab, đăng xuất, cookie và chuyển hướng trên domain thực khi phát hành.
- Định mức pool theo tổng kết nối của từng DB khi tăng số replica. Theo dõi p95/p99 ở Gateway, thời gian chờ pool, số lỗi gRPC, tỷ lệ `travel_checked=false`, độ trễ OSRM và hàng đợi. Thử tải lại trên hạ tầng đích trước khi tăng replica.

### Kiểm tra lịch

`GET /api/v1/trips` nhận đồng thời `overlaps_from` và `overlaps_to` theo RFC 3339 có múi giờ. Cửa sổ tối đa 400 ngày, bao gồm đầu và loại trừ cuối. Hai chuyến chỉ tiếp giáp không trùng. Cursor gắn với người dùng, bộ lọc và cửa sổ. Dùng cursor trả về đúng bộ lọc.

`GET /api/v1/trips/{trip_id}/plan/conflicts` đọc quyền, phiên bản và lịch bằng một truy vấn. Trip trả kết nối trước khi hỏi Travel. Cảnh báo gồm trùng giờ, ngày dài hơn 12 giờ sau khi hợp nhất các khoảng trùng, hoạt động qua nửa đêm và khoảng di chuyển quá ngắn. Cảnh báo chỉ để tham khảo. Giới hạn bảo vệ là 20.000 hoạt động có thời gian và 10.000 cảnh báo. Khi vượt giới hạn API trả 429.

Trip gửi tối đa một RPC cho 40 chặng có hướng khác nhau, xét mọi cặp hoạt động liên tiếp không trùng giờ và khác địa điểm, không bỏ qua khoảng trống dài. Khi vượt 40 chặng, Trip ưu tiên chặng cần tốc độ cao nhất (khoảng cách đường chim bay chia khoảng trống). Khoảng cách này chỉ để xếp thứ tự, không được trả như thời gian di chuyển. Travel chia các chặng thành nhóm tối đa 8 và xử lý tối đa 2 nhóm đồng thời trong mỗi RPC. Hạn gọi Travel là 1,2 giây hoặc ngắn hơn theo thời gian còn lại của yêu cầu. Khi thiếu kết quả, Web vẫn hiển thị các cảnh báo đã biết. Chế độ dự phòng không được diễn giải là đã kiểm tra thành công mọi chặng.

`travel_coverage` ghi tổng số chặng, số đã kiểm tra, số chưa kiểm tra và tối đa 50 chặng chưa kiểm tra kèm lý do: `MISSING_LOCATION`, `MISSING_COORDINATES`, `ROUTE_UNAVAILABLE`, `LEG_LIMIT`, `LONG_GAP`. Hai lý do cuối đều do vượt 40 chặng, `LONG_GAP` dành cho khoảng trống từ 3 giờ. `travel_checked` chỉ đúng khi không còn chặng nào chưa kiểm tra.

`travel_mode` nhận `DRIVING` (mặc định), `WALKING`, `CYCLING`. Đi bộ và xe đạp cần `OSRM_WALKING_URL`, `OSRM_CYCLING_URL` trỏ tới máy chủ riêng của từng hồ sơ. Thiếu cấu hình hoặc trùng URL ô tô thì chặng là `ROUTE_UNAVAILABLE`, không lấy thời gian ô tô thay thế. Chưa có xe máy và phương tiện công cộng vì provider không hỗ trợ.

### Điểm neo theo ngày và đồ mang theo

`day_anchors` trong `GET /api/v1/trips/{trip_id}/plan` cho biết địa điểm đại diện từng ngày và nguồn: hoạt động đầu tiên có địa điểm, nơi lưu trú phủ qua ngày đó, hoặc điểm đến khi cả chuyến chỉ ở một khu vực. Không đủ dữ liệu thì để trống kèm `missing_reason`. Travel dùng cùng quy tắc để chọn thời tiết, nên ngày chưa rõ địa điểm không mượn thời tiết của ngày khác và gợi ý trả `DAY_LOCATION_UNKNOWN`.

Gợi ý đồ mang theo dựa trên ý định trước, loại địa điểm sau. Hoạt động bơi cần đồ bơi. Ăn, đi dạo, chụp ảnh ở biển thì không. Hoạt động chung chung ở biển chỉ tạo gợi ý có `condition`. Loại hoạt động không nhận ra thì không suy luận.

Đặt `OSRM_URL` tới OSRM driving tự quản. Thời gian là ước tính theo hồ sơ xe, không bao gồm giao thông trực tiếp. Cấu hình cả `OSRM_DRIVING_GRAPH_REVISION` và `OSRM_DRIVING_PROFILE_REVISION` theo đúng dữ liệu đã trích xuất để dùng cache bảng tuyến đường trong PostgreSQL của Travel. Cập nhật revision khi thay dữ liệu hoặc hồ sơ. Thiếu revision thì bỏ qua cache bền vững. Không dùng endpoint demo công cộng, giá trị bịa hoặc dữ liệu mock cho kết quả đã kiểm tra.

### Price Watch

```sh
corepack pnpm price-watch:check
corepack pnpm price-watch:check --env-file path/to/automation.env
```

Lệnh chỉ đọc tệp Automation được chọn. Không ghép thêm biến shell, không in khóa, không truy cập mạng, không xác minh số dư hoặc quyền gọi dịch vụ. Lệnh đọc mặc định `apps/automation-service/.env`. `PAUSED` nghĩa là worker đang tắt, `MOCK` chỉ dùng phát triển, `READY` nghĩa là worker đã bật với đủ trường cấu hình. Lỗi cấu hình trả mã khác 0. Kiểm tra riêng `production`, `provider` và `liveReady` trước khi triển khai.

- Giữ `PRICE_WATCH_WORKER_ENABLED=false` khi chỉ thử Web. `env:init` có thể lưu khóa SearchApi và bật worker khi chưa chọn provider. Đừng đưa khóa vào môi trường thử. Lệnh `price-watch:setup` sẽ bật worker.
- Production chọn rõ `SEARCHAPI_GOOGLE_FLIGHTS` với `SEARCHAPI_API_KEY`, hoặc `TRAVELPAYOUTS_CACHE` với `TRAVELPAYOUTS_TOKEN` và `TRAVELPAYOUTS_VND_VERIFIED=true` sau khi xác nhận đơn vị tiền. Không chạy mock trong production.
- Giới hạn ban đầu mỗi chu kỳ là 20 lượt xử lý tuần tự, chu kỳ 1.000 ms, timeout 5.000 ms, lease 30.000 ms. Timeout phải nhỏ hơn lease. Batch không đảm bảo hạn mức dùng chung giữa replica. Bắt đầu với một worker có giám sát hạn mức, lỗi 429, retry và lease hết hạn. Kiểm tra ngân sách thật trước khi bật thêm worker.

## Đo lại trên dữ liệu riêng

Cần Java và JMeter 5.6.3. Đặt `JMETER_HOME` trỏ tới thư mục JMeter và `JMETER_JAVA` tới tệp java nếu Java không có trong PATH. Dùng cùng giá trị `WOLFARI_DEMO_PROFILE` trong mỗi cửa sổ bên dưới. Demo thường và demo đo tải dùng chung cổng 13000 và 15432, cần chạy lần lượt. Các volume và manifest tách biệt.

```powershell
$env:WOLFARI_DEMO_PROFILE = 'performance'
$env:OSRM_URL = 'http://127.0.0.1:5001'
corepack pnpm demo:init
corepack pnpm demo:start
```

Trong cửa sổ thứ hai, chạy lần lượt và giữ nguyên mã trong khi đo.

```powershell
$env:WOLFARI_DEMO_PROFILE = 'performance'
corepack pnpm demo:check
corepack pnpm demo:perf:smoke
corepack pnpm demo:perf:load
corepack pnpm demo:perf:schedule
corepack pnpm demo:stop
```

Bộ TD06 tạo 100 chuyến, 600 lượt thành viên, 4.000 hoạt động, 100 quỹ và 100 theo dõi giả lập. PERF01 dùng 5 người trong 30 giây. PERF02 và SCHEDULE tăng đến 50 người trong 10 giây, làm nóng 60 giây, đo 600 giây. SCHEDULE kiểm tra 12 chuyến phù hợp mỗi người và 36 cảnh báo di chuyển với hai chặng lặp lại theo hai chiều. Kết quả này chủ yếu phản ánh cache nóng khi đã ghim revision. Bài đo yêu cầu đủ người, không có mẫu lỗi trong cửa sổ đo và p95 từng API dưới 2 giây. Xem `summary.json` và `samples.csv` tại `.local/demo-performance/reports/`. Tránh chia sẻ tệp riêng chứa phiên hoặc mật khẩu.
