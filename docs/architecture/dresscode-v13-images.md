# Dresscode v13 — ảnh tham khảo

Cập nhật ngày 10/12/2026 theo yêu cầu hiển thị 48 ảnh đã có và tìm ảnh cho đủ 77 phong cách.

Theo yêu cầu tiếp theo, ảnh **Áo ngũ thân tay chẽn** (`ao_ngu_than`) được thay
bằng ảnh Nam Tuyên do người dùng cung cấp. Override được giữ riêng với dữ liệu
gốc; version ảnh và cache Web đã tăng để tải ảnh mới.

## Dữ liệu và hiển thị

- 44 URL gốc được giữ lại.
- 4 URL gốc bị lỗi được sửa hoặc thay nguồn: Streetwear phom rộng, Áo tấc tay thụng,
  Boho phóng khoáng và Gorpcore đường phố.
- Bổ sung ảnh cho 29 phong cách còn thiếu. Thư viện hiện có 77/77 ảnh tham khảo.
- Bộ JSON/XLSX biên tập ban đầu không bị sửa. Trạng thái chưa duyệt ban đầu vẫn được giữ.

`dresscode-v13-images.ts` nối ảnh có sẵn với
`dresscode-v13-image-supplements.ts`. Mỗi ảnh có URL, trang nguồn, attribution,
trạng thái kiểm tra và ghi chú. Ảnh bổ sung có thể là ảnh cá nhân, ảnh ghép hoặc
ảnh sắp các món đồ; metadata ghi rõ giới hạn, không khẳng định đó là ảnh nhóm du lịch.
Ảnh Balletcore gốc chỉ minh họa yếu bằng blouse và chân váy dài; được giữ theo
dữ liệu người dùng cung cấp.

Ảnh xuất hiện trong thư viện, gợi ý và các phương án đã lưu. Việc chọn ảnh giữ
đúng định danh trang phục; màu sắc vẫn là lựa chọn độc lập. Hai mã
`v13:normcore` và `v13:nautical_casual` vẫn tách khỏi định danh lịch sử.
Các getter trả bản sao metadata để phía gọi không sửa ảnh chuẩn của catalog.

Ảnh dùng `REFERENCE_ONLY`; việc hiển thị không xác lập quyền sở hữu hoặc quyền
tái sử dụng thương mại. Trạng thái này không nâng bằng chứng xu hướng.
UI vẫn xử lý lỗi tải ảnh bằng placeholder.

## Đồng bộ và kiểm chứng

Backend và mock Web dùng cùng 14 module qua `sync-dresscode-concepts.mjs`;
catalog version và cache key được cập nhật. OpenAPI chấp nhận
`image_status: REFERENCE_ONLY` và types Web được tạo lại từ schema.

Nguồn ảnh và kết quả tải từng mục nằm tại
`output/dresscode-v13-images-20261210/all-77-image-manifest.json` trong workspace.
Các log backend, frontend, ảnh chụp desktop/mobile và kết quả browser nằm cùng thư mục.

Kết quả: 77/77 ảnh tải bằng Chromium; desktop 1440 px và mobile 390 px không tràn
ngang, tìm và chọn Dark Academia giữ đúng ảnh. Backend đạt 129/129 kiểm thử,
scoped ESLint và build. Frontend full ESLint và build cuối đạt; lượt test toàn bộ
ban đầu đạt 500/501. Một fixture discovery thiếu catalog được bổ sung theo contract;
chạy lại discovery, editor và suggestions đạt 74/74. Không chạy lại toàn bộ suite
sau thay đổi chỉ ở fixture kiểm thử.

Thay đổi ảnh không cần migration mới và không thay dữ liệu DB.
