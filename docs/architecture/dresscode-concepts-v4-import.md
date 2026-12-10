# Nhập catalog concept trang phục v4

Ngày đối chiếu: **09/12/2026**. Nguồn do người dùng cung cấp ở thư mục workspace:

- `wolfari_concepts_anh_theo_dia_diem_v4_ngu_than.json`
- `wolfari_concepts_anh_theo_dia_diem_v4_ngu_than.xlsx`
- Quy tắc sản phẩm: `wolfari_dac_ta_goi_y_trang_phuc.md`, phiên bản **1.1**.

## 1. Nguồn dữ liệu và đối chiếu

JSON là nguồn dữ liệu nhập cho catalog ứng dụng. Excel là bản biên tập, đối chiếu kiểu dáng và duyệt ảnh; sheet `DOC_HUONG_DAN!B10` ghi rõ màu được lưu riêng trong JSON.

Kiểm đếm toàn bộ dữ liệu:

| Hạng mục              | Kết quả                                             |
| --------------------- | --------------------------------------------------- |
| Concept               | 38 ID duy nhất                                      |
| Màu                   | 36 ID duy nhất                                      |
| Liên kết concept–màu  | 190 cặp duy nhất, mỗi concept có 5 màu theo ưu tiên |
| Tag loại địa điểm     | 29; mọi tag của concept đều có trong bảng nhãn      |
| Tham chiếu liên kết   | Không có concept hoặc màu không tồn tại             |
| Ảnh theo đơn vị nguồn | 36 Pexels, 1 Vietrek Travel, 1 ONOFF                |

Đã đọc cả 5 sheet Excel: `ANH_DI_SAN_THEO_NOI`, `DUYET_ANH_NHOM`, `CONCEPT_KIEU_DANG`, `TAG_DIA_DIEM`, `DOC_HUONG_DAN`. Tên, ID và toàn bộ điều kiện matching của 38 concept khớp JSON. Excel không có ảnh nhúng offline; dùng 38 công thức `IMAGE` ở mỗi sheet concept và duyệt ảnh.

Các ô còn nội dung cũ hoặc diễn đạt khác JSON được ghi nhận, không sửa nguồn trong lần nhập:

| Ô/phần Excel                                  | Chênh lệch                                                 | Cách xử lý khi nhập                                              |
| --------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| `CONCEPT_KIEU_DANG!R27`                       | URL Pexels trekking cũ; `C27` và JSON đã là Vietrek Travel | Dùng URL và metadata từ JSON                                     |
| `CONCEPT_KIEU_DANG!P27`                       | Mô tả ảnh trekking cũ                                      | Dùng ghi chú JSON                                                |
| `CONCEPT_KIEU_DANG!P18`, `DUYET_ANH_NHOM!H19` | Ghi chú áo dài cách tân khác câu chữ                       | Giữ trạng thái chưa đủ bằng chứng kiểu dáng/bối cảnh             |
| `CONCEPT_KIEU_DANG!O42`, `DUYET_ANH_NHOM!E43` | ONOFF là đơn vị đăng, không phải tác giả đã xác minh       | `photographer` vẫn null; attribution nêu đơn vị nguồn            |
| `DUYET_ANH_NHOM!A2`                           | Caption cũ “37 Pexels + 1 Khám phá Huế”                    | Không dùng caption làm số liệu runtime                           |
| Cột L của `CONCEPT_KIEU_DANG`                 | Còn nhãn vector tự tạo                                     | Không diễn giải đây là ảnh vector hoặc tài sản do Wolfari sở hữu |

## 2. Quy tắc nhập và phiên bản thuật toán

`recommendation_defaults` trong JSON là mô hình **1.0.0** cũ. Dữ liệu concept, màu và nguồn ảnh được nhập, còn điều kiện lọc/xếp hạng tuân theo đặc tả **1.1**:

- Không dùng `S >= 0.70` hoặc `D >= 0.65` để kết luận normal.
- Nội quy đánh giá theo cặp concept–lượt ghé. Có `BLOCK` ở bất kỳ lượt nào thì loại concept khỏi gợi ý toàn phạm vi.
- Normal yêu cầu thời lượng lượt ghé không vượt thời lượng biên tập của concept; thiếu dữ liệu không bị thay bằng giá trị thuận lợi.
- Thiếu thời lượng vẫn có thể xét special bằng điểm khám phá độc lập với D; không tự điền số phút.
- Lọc trước, xếp giảm dần rồi lấy tối đa 3 concept. Ngày/chuyến ưu tiên coverage theo giờ, sau đó điểm trung bình có trọng số và ID ổn định.
- Special thuộc chi tiết lượt ghé, không bị trộn vào danh sách normal của ngày/chuyến.

Theo yêu cầu cập nhật ngày **10/12/2026**, runtime dùng mô hình `place-duration-v1.2` và bỏ hoàn toàn mức đi bộ khỏi điều kiện lọc, điểm xếp hạng và dữ liệu cần bổ sung. Các trường `walking_level`/`max_walking_level` trong dữ liệu lịch sử không còn tác động đến kết quả. Với `K` là mức khớp loại địa điểm, `D` là mức phù hợp thời lượng và `W` là thời tiết đã xác minh, điểm normal là `(0.35K + 0.20D + 0.15W) / 0.70`; nếu thiếu thời tiết thì bỏ thành phần `W` và chia cho `0.55`. Điểm special là `(0.35K + 0.15W) / 0.50`, hoặc `K` nếu thiếu thời tiết. Các điều kiện về loại địa điểm, thời lượng, khung giờ và nội quy vẫn được áp dụng.

Nguồn v4 vẫn đặt tên `max_continuous_hours_estimate`. Lần nhập này tiếp nhận các số đó làm **ước lượng biên tập theo một lượt ghé** theo yêu cầu triển khai dataset của người dùng, tương ứng ý nghĩa `recommended_visit_duration_hours` trong đặc tả 1.1. Đây là quyết định chuyển đổi ý nghĩa dữ liệu có ghi nhận, không phải xác nhận lại khả năng mặc liên tục. Giữ nguồn và trạng thái `editorial_hypothesis_not_validated`; không diễn giải rằng 3 lượt đạt 2 giờ đồng nghĩa có thể mặc liên tục 6 giờ.

Hai concept `resort_evening` và `elegant_evening` yêu cầu khung giờ tối thực tế. Không suy buổi tối từ tên resort/nhà hàng, không suy ý định chụp ảnh hay trekking từ địa điểm.

## 3. Ảnh và concept áo ngũ thân

Toàn bộ 38 ảnh vẫn có trạng thái cần duyệt. Nhập URL không có nghĩa quyền sử dụng hoặc độ chính xác kiểu dáng đã được phê duyệt. Giữ nguồn, ghi công, trạng thái review và nhãn ảnh tham khảo; không coi màu trong ảnh là màu Dresscode đã chọn. Ảnh lỗi hoặc không thể hiển thị phải có placeholder.

- `ngu_than_hue`: ảnh nhóm 7 người từ ONOFF, tác giả chưa rõ, địa danh trong ảnh chưa xác minh, quyền tái sử dụng chưa xác minh. Không tuyên bố ảnh chụp ở Huế. Nguồn đánh dấu `permission_review_required`; ảnh là tham chiếu cần xin phép trước khi phát hành.
- `functional_trekking`: ảnh Vietrek Travel thay cho Pexels theo nguồn v4; `rights_unverified_reference_only`, chưa có giấy phép xác minh.
- `modern_ao_dai`: ảnh chưa đủ bằng chứng đồng thời về phom cách tân và bối cảnh, `style_and_place_review_required`.
- Các ảnh Pexels còn trạng thái duyệt biên tập/hình ảnh; `license_url` là thông tin nguồn, không phải kết quả kiểm tra quyền ảnh người mẫu hay sự bảo trợ.

Concept `ngu_than_hue` có thể được xét special theo thuộc tính trang phục và metadata của lượt ghé, không lấy địa danh chưa xác minh trong ảnh làm điều kiện địa điểm.

## 4. Dữ liệu địa điểm lúc chạy

Catalog chỉ cung cấp tag loại địa điểm; không có bảng ánh xạ POI thực theo provider và `provider_place_id`. Những trường như tag, nội quy, thời lượng và thời tiết phải đến từ dữ liệu chuyến đi/địa điểm có căn cứ. Loại địa điểm đã lưu được đọc từ `selected_locations.metadata.categories` rồi ánh xạ sang các tag tương đương; chỉ yêu cầu bổ sung khi chưa có dữ liệu phù hợp.

Không biến tên thành phố, tên ảnh, caption hoặc `depicted_place` thành metadata POI đã xác minh. Thiếu các trường bắt buộc thì trả trạng thái chưa đủ dữ liệu và thông tin cần bổ sung; không bịa dữ liệu để điền đủ ba gợi ý.

## 5. Migration bảo toàn lịch sử

`V017.sql` chỉ thay thế hàm `dresscode_v11_valid_outfit_reference` và ghi phiên bản migration:

- Chấp nhận đúng 38 cặp ID/tên từ dataset v4.
- Giữ nguyên 20 cặp ID/tên trong catalog ứng dụng trước lần nhập, gồm 8 cặp lịch sử đã được V016 hỗ trợ.
- Tổng cộng 58 ID riêng biệt. Không đổi ID hoặc tên của option cũ sang concept mới.
- Reference không null chỉ hợp lệ cho thuộc tính `GARMENT`, mode `REQUIRED` hoặc `RECOMMENDED`, và tên phải khớp chính xác với ID.
- `outfit_id=null` vẫn cho phép lựa chọn nhập riêng theo bộ validation hiện hành.
- Không cập nhật options, votes, decisions, snapshot, timestamp hoặc mở khóa bằng chứng đã có phiếu.

Migration không đổi mô hình bình chọn hay phân cấp Dresscode. Việc nhập catalog không tự chuyển phiếu màu/trang phục cũ thành phiếu cho một cặp concept–màu.

## 6. Kiểm chứng migration

Test chuyên biệt: `scripts/dresscode-v11-concept-catalog-migration.test.mjs`.

Test kiểm tra đủ 58 cặp ID/tên, không có lệnh viết lại bảng nghiệp vụ, upgrade/replay giữ nguyên lịch sử, chấp nhận 116 tổ hợp ID/mode, từ chối tên sai/ID lạ/thuộc tính sai và giữ khóa option sau phiếu đầu tiên. PostgreSQL test dùng `withIsolatedTripDatabase`: container tạm, cổng loopback ngẫu nhiên, không đọc URL DB môi trường và không dùng Plan hoặc database của người dùng.

Kiểm chứng ngày 09/12/2026:

- `node --check scripts/dresscode-v11-concept-catalog-migration.test.mjs`: PASS.
- `node --test scripts/dresscode-v11-concept-catalog-migration.test.mjs`: **7/7 PASS**, exit 0, chạy trên PostgreSQL 17 trong container cách ly đã được dọn sau test.
- `corepack pnpm exec eslint scripts/dresscode-v11-concept-catalog-migration.test.mjs`: PASS.
- `corepack pnpm exec prettier --check scripts/dresscode-v11-concept-catalog-migration.test.mjs docs/architecture/dresscode-concepts-v4-import.md`: PASS.
- Đối chiếu trực tiếp JSON nguồn với SQL: đủ 38 cặp ID/tên khớp chính xác; 8 cặp V016 giữ nguyên; tổng 58 ID duy nhất.

SHA-256 của V017: `b966fb10d4527a043a78dd0b1e195e4a55ed258d4c3b6ea2a33dc01d1140813d`.

Các kết quả này xác minh migration và dữ liệu tham chiếu, không phải bằng chứng đã áp migration vào môi trường người dùng hoặc đã phê duyệt quyền ảnh.
