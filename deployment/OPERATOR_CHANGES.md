# So sánh bản phát hành và quản lý cấu hình

Dùng [Wolfari CLI trên Windows](WINDOWS_CLI.md) từ clone sạch đã review. Quy trình dưới đây giữ riêng phiên bản mã nguồn, cấu hình thực tế và bằng chứng phục hồi. Không lưu giá trị bí mật, địa chỉ quản trị hoặc bản sao cấu hình trong Git, Actions hay báo cáo.

## Trước khi phát hành

```powershell
wolfari version
wolfari diff
wolfari config diff
wolfari plan
wolfari readiness
```

- `diff` so sánh hai commit đang chạy với hai đầu `main`, đếm file, migration và thay đổi vận hành. Danh sách hiển thị tối đa 40 đường dẫn mỗi repo. Xem liên kết so sánh để review đầy đủ. `DOCS_ONLY` là gợi ý khi chỉ đổi nhóm tài liệu đã nhận diện.
- `config diff` so sánh các template và validator đã khai báo theo đúng cặp SHA. Lệnh chỉ liệt kê tên biến thêm, bỏ, đổi mặc định và đường dẫn validator thay đổi. Dùng `plan` để kiểm cấu hình trên VPS. Nếu lịch sử phân nhánh, cây Git không đầy đủ, phiên bản đang chạy hoặc `main` đổi trong lúc so sánh, dừng lại và kiểm tra cặp mới.
- `readiness` tổng hợp các kiểm tra vận hành tại VPS. Đọc từng cảnh báo theo [hướng dẫn chẩn đoán](WOLFARI_OPS.md#đọc-kết-quả-kiểm-tra-mở-rộng). Mã thoát 0 của `diff` chỉ xác nhận đã so sánh được.

## Mỗi thay đổi cấu hình có một phiên bản

1. Trong phiếu vận hành riêng, ghi mã thay đổi, thời điểm, cặp SHA trước và sau, digest, tên biến, dịch vụ bị ảnh hưởng, người duyệt và cách hoàn tác. Dùng [bảng cấu hình](ENVIRONMENT.md) để xác định chủ sở hữu. Mẫu mới trong Git không tự cập nhật các tệp trên VPS.
2. Kiểm thử trên môi trường cô lập. Biến công khai `VITE_*` cần build Web mới. Không đặt secret vào bundle. Với runtime, kiểm tra cả hai đầu cấu hình dùng chung như Gateway/Identity, Trip/Finance hoặc Finance/Automation.
3. Trước khi thay đổi máy thật, xác minh cửa sổ bảo trì, quyền truy cập dự phòng và bản phục hồi cần thiết. Giữ bản cấu hình cũ đã mã hóa ngoài Git, kèm mã phiên bản và quyền tệp. Chỉ thay các giá trị đã duyệt, thay tệp nguyên tử và giữ đúng owner/mode. `env-sync` trên fixture không dùng để sửa production.
4. Chạy kiểm tra cấu hình trên bản đã duyệt trước khi khởi động dịch vụ. Với thay đổi runtime độc lập, chỉ [khởi động lại ứng dụng liên quan](WOLFARI_OPS.md#khởi-động-lại-một-app) sau khi được phép. Nếu nhiều dịch vụ cần khớp đồng thời, lập lịch bảo trì chung. Không bỏ qua cảnh báo validator, migration hoặc bản công cụ cũ.
5. Kiểm tra `status`, `health`, `features`, `readiness`, HTTPS và luồng bị ảnh hưởng. Ghi kết quả và biên nhận đã che dữ liệu riêng. Khi lỗi, giữ bằng chứng, hoàn nguyên đúng phiên bản cấu hình tương thích và kiểm tra lại dịch vụ liên quan. `rollback plan` chỉ so sánh schema. Không tự đổi symlink hoặc hạ schema.

## Yêu cầu backup lạnh

Với [chính sách thủ công](WOLFARI_OPS.md#sao-lưu-thủ-công), kiểm tra `policy=MANUAL serviceReady=true timerEnabled=false`. CLI cho phép tạo bản đầu tiên khi `backup-local MISSING` và bản tiếp theo dù tuổi bản cũ đã qua 36 giờ. Chính sách thay đổi trong lúc xác nhận sẽ hủy yêu cầu. Tự chọn thời điểm sao lưu trước thay đổi có nguy cơ mất dữ liệu.

`wolfari backup status` chỉ đọc metadata. Chỉ dùng `wolfari backup create` sau khi đã chuẩn bị [backup và phục hồi](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/WOLFARI_VPS_DEPLOY.md), kiểm tra nơi giữ khóa giải mã và được chấp thuận gián đoạn. Backup lạnh dừng ứng dụng và storage. Nếu sao lưu thất bại, dịch vụ có thể vẫn đang dừng.

CLI từ chối phiên không tương tác, phiên phát hành đang mở, setup chưa sẵn sàng hoặc bản sao dang dở. Đối chiếu digest đang chạy rồi nhập đúng `BACKUP <12 ký tự đầu digest>` trong năm phút. CLI kiểm tra lại phiên, phiên bản và cấu hình. VPS đối chiếu checksum của unit và script, kiểm tra khóa phát hành trước khi yêu cầu systemd chạy và dùng `age` với đầu vào rỗng để kiểm tra khóa nhận công khai. Khóa phát hành được lấy lại trong script khi job thực sự chạy. Thiếu unit, cấu hình hoặc quyền hợp lệ thì giữ nguyên hiện trạng và xử lý điều kiện còn thiếu.

`QUEUED` chỉ xác nhận đã gửi yêu cầu. Kiểm tra trạng thái job, cặp SHA thực sự được sao lưu, thời gian bản sao mới, SHA-256, `wolfari backup status` và `wolfari health`. Nếu mất kết nối hoặc chưa rõ kết quả, kiểm tra journal và job hiện có trước khi cân nhắc thử lại. Chuyển bản mã hóa ra ngoài VPS và thử phục hồi trên máy trống cô lập. Ghi bằng chứng hai bước này riêng, không suy ra từ tuổi file, trạng thái timer hay mã thoát của CLI.
