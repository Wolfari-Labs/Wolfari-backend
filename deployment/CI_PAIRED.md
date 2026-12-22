# Kiểm tra PR Backend và Web

## Khi chỉ sửa một repo

Tạo PR như bình thường. CI đọc dữ liệu hợp đồng từ nhánh `main` của repo còn lại và ghi SHA đã dùng trong phần tóm tắt. Backend đối chiếu danh sách module, đường dẫn nguồn và SHA-256 với manifest Web. Web kiểm tra kiểu TypeScript bằng `node scripts/gen-api.mjs --check`. Mỗi repo chỉ chạy công cụ của chính mình.

## Khi sửa OpenAPI và Web cùng lúc

1. Push hai nhánh. Mở PR ở mỗi repo. Ghi một dòng riêng vào phần mô tả của mỗi PR, thay phần trong ngoặc bằng SHA commit đầy đủ 40 ký tự của nhánh đối tác.

   - PR Backend dùng `Wolfari-Web-SHA: <SHA của Web>`.
   - PR Web dùng `Wolfari-Backend-SHA: <SHA của Backend>`.

2. Khi cập nhật commit đối tác, thay SHA trong mô tả. Sự kiện sửa PR chạy lại CI. Nếu SHA sai định dạng hoặc khai báo trùng, CI dừng. Kiểm tra SHA trong phần tóm tắt trước khi duyệt.
3. Sau khi merge cả hai, chờ CI push và gói khớp hai đầu `main`. Cặp ghim trên PR chỉ dùng để phát hiện sai khác sớm. Bước đóng gói luôn kiểm tra lại API và kiểu được tạo từ nguồn chính thức.

## Quy tắc merge và phát hành

Sau lần chạy đầu tiên trên PR, thêm `Backend CI gate` của GitHub Actions vào required status checks của ruleset Backend `main`. Giữ yêu cầu review hiện có và giữ check `Lint, test and build` của Web. Kiểm tra lại ruleset đang áp dụng. Gate thất bại nếu một job bắt buộc bị lỗi, hủy hoặc bỏ qua. Chỉ `paired-preflight` được bỏ qua khi chạy trên push.

Nếu một lần push chỉ sửa tài liệu, bản tóm tắt gợi ý kiểm tra `wolfari diff`. Đối chiếu cả hai nhánh với production vì có thể còn thay đổi chưa phát hành từ trước. CI và đóng gói vẫn chạy. Gói AMD64 mới yêu cầu lưu 30 ngày theo giới hạn của GitHub. Giữ bản phát hành đã duyệt ở kho sao lưu độc lập.

Tài khoản vận hành cần bật thông báo Actions cho các workflow liên quan. Xem job đầu tiên thất bại và phần tóm tắt. Nếu job phát hành gặp lỗi, đối chiếu [hướng dẫn khôi phục](PAIRED_RELEASE.md#khi-có-lỗi) trước khi thực hiện thao tác tiếp theo.
