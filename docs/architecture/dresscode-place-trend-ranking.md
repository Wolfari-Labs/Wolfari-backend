# Xếp hạng trang phục theo địa điểm, xu hướng và thời tiết — 1.3

Ngày: **10/12/2026**.

Luồng outfit-library hiện tại đã chuyển sang [catalog và policy v13](dresscode-v13-integration.md).
Tài liệu dưới đây mô tả engine v4/1.3 được giữ để tương thích và truy vết lịch sử.

Mô hình `place-trend-v1.3` thay công thức 1.2 trong mã nguồn và được đồng bộ sang
mock Web. Chưa triển khai dịch vụ hoặc thay đổi dữ liệu Plan. Các giá trị trong
ví dụ kiểm thử ở cuối chỉ minh họa công thức, không phải bảng điểm thật.

## Điều kiện lọc giữ nguyên

- K chỉ kiểm tra tag loại địa điểm: có ít nhất một tag trùng thì K = 1; không
  trùng thì K = 0,2. Thiếu tag vẫn là chưa đủ dữ liệu.
- Gợi ý normal cần K = 1, thời lượng ghé không vượt mức biên tập, khớp buổi khi
  concept có yêu cầu và không bị BLOCK.
- BLOCK tại bất kỳ lượt ghé nào vẫn loại concept khỏi cả phạm vi ngày/chuyến.
- Coverage tính theo thời lượng tất cả lượt ghé trong phạm vi. Ngày/buổi cần ít
  nhất 60%; chuyến cần ít nhất 70%, đồng thời từng ngày cần ít nhất 50%.
- Thiếu dữ liệu bắt buộc để xét một lượt ghé không được loại giờ của lượt đó
  khỏi mẫu số coverage.

## Công thức xếp hạng

Các thành phần là số hữu hạn trong [0, 1]:

| Thành phần           | Ý nghĩa                                                              | Hệ số |
| -------------------- | -------------------------------------------------------------------- | ----- |
| P (`place_priority`) | Mức ưu tiên đã cấu hình cho concept tại địa điểm                     | 0,5   |
| T (`trend_score`)    | Điểm tham khảo xu hướng theo nhóm phong cách trong khảo sát Việt Nam | 0,3   |
| W (`weather_fit`)    | Mức phù hợp với thời tiết đã xác thực của lượt ghé                   | 0,2   |

K và thời lượng chỉ tham gia lọc; không đưa vào công thức mới.

Khi đủ dữ liệu:

`S = 0,5P + 0,3T + 0,2W`.

Khi thiếu W:

`S = (0,5P + 0,3T) / 0,8`.

Hàm độc lập `calculateConceptRankingScore` trả `null` khi P hoặc T chưa có, hoặc
bất kỳ thành phần được cung cấp nào không hợp lệ. Giá trị 0 là dữ liệu hợp lệ;
null/undefined của W có nghĩa thiếu dữ liệu. Không tự thay P bằng K, T bằng độ
ưu tiên màu, hay W bằng 1.

Registry riêng cung cấp P nền cho toàn bộ 38 concept của catalog hiện tại và
chỉ cộng T cho bốn ánh xạ nhóm có căn cứ. T = 0 khi không có căn cứ hoặc nguồn
đã hết hạn có nghĩa **không cộng ưu tiên xu hướng**, không phải đo được phong
cách đó không phổ biến. ID ngoài catalog không được tự tạo điểm.
`null` của điểm xếp hạng không đồng nghĩa lượt ghé không phù hợp, và không được
tự làm giảm mẫu số coverage.

## Tổng hợp và sắp xếp

- Chỉ xếp hạng những concept đã qua toàn bộ điều kiện lọc và ngưỡng coverage.
- Một lượt ghé: S giảm dần, sau đó ID tăng dần khi hòa điểm.
- Ngày/buổi/chuyến: lấy trung bình S theo thời lượng các lượt đủ điều kiện; xếp
  điểm trung bình giảm dần, sau đó ID tăng dần khi hòa điểm.
- Coverage chỉ là điều kiện tối thiểu và thông tin giải thích, không còn đứng
  trước S trong thứ tự sắp xếp.
- Xếp toàn bộ ứng viên trước khi lấy tối đa ba kết quả.
- P trong `ConceptVisitEvaluation` nay là `place_priority`, T là `trend_score`.
  Điểm khám phá special dùng cùng S mới và vẫn ở danh sách riêng, chỉ tại một
  lượt ghé. Các điều kiện special, khung giờ, provisional và số phút tham khảo
  giữ nguyên. S không phụ thuộc thời lượng, nên special thiếu thời lượng vẫn
  có thể xếp hạng; normal thiếu thời lượng vẫn là unknown.

## Dữ liệu P: ưu tiên biên tập có nguồn

`concept-ranking-data.ts` lưu registry nguồn, cấu hình P, ánh xạ nhóm T và
phiên bản độc lập. Snapshot v4, ảnh, màu và ID concept giữ nguyên.

Các số P sau là **chính sách biên tập MVP**, không phải số đo từ nghiên cứu:

| P    | Căn cứ                                                                           |
| ---- | -------------------------------------------------------------------------------- |
| 1,00 | Liên hệ văn hóa với địa điểm cụ thể, có nguồn và định danh địa điểm đã đối chiếu |
| 0,85 | Nguồn có khuyến nghị đặc tính trang phục phù hợp bối cảnh                        |
| 0,70 | Liên hệ thẩm mỹ do Wolfari biên tập, có ghi rõ suy luận                          |
| 0,50 | Mức nền được cấu hình rõ cho concept, không mang nghĩa đặc trưng địa điểm        |

Áo dài tại Hội An có nguồn từ cơ quan di sản Hội An. Override cụ thể chỉ nhận
cặp `WOLFARI` / `dn-pho-co-hoi-an`, đối chiếu từ `data/poi/danang_golden.csv`
và hợp đồng provider trong `src/poi-catalog.ts` của Travel. Override chỉ kích
hoạt khi lượt ghé thực sự mang cặp đó; không truy cập hay sửa snapshot DSS.

P cần liên kết concept với định danh địa điểm ổn định (`provider`,
`provider_place_id`) hoặc cấu hình fallback theo tag đã được biên tập rõ ràng.
Ưu tiên override địa điểm, sau đó lấy giá trị cao nhất trong các rule tag áp
dụng, rồi mức nền. Không cộng điểm theo số tag hoặc số nguồn. Không suy danh
tính địa điểm từ tên thành phố hay caption ảnh. Chưa có mapping Huế đáng tin
cậy nên không tự tạo override Huế cho `ngu_than_hue`.

Nguồn Du lịch Việt Nam hỗ trợ quy định ăn mặc ở đền/chùa và trang phục phù hợp
cho một số bối cảnh ngoài trời. Nguồn Vietnam Airlines hỗ trợ liên hệ trang phục
linen và đi dạo biển. Chuyển các thông tin này thành ưu tiên cho tên concept
vẫn là quyết định biên tập, không phải nguồn đã chấm các số P trên.

## Dữ liệu T: khảo sát nhóm phong cách

Nguồn chính là _Factors Influencing Gen Z's Fashion Shopping Behavior in
Vietnam_, IJSRM, công bố **08/10/2026**, DOI `10.18535/ijsrm/v14i10.em01`.
Figure 2 hỏi lựa chọn nhóm trang phục khi đi chơi vào dịp đặc biệt:

| Nhóm khảo sát        | Số lựa chọn / mẫu | Concept được ánh xạ             |
| -------------------- | ----------------- | ------------------------------- |
| Streetwear/Casual    | 127/209           | `city_streetwear`               |
| Minimalist/Old Money | 98/209            | `minimal_casual`                |
| Y2K/Vintage/Retro    | 85/209            | `retro_vintage`, `retro_street` |

T lấy tỷ số đếm trên 209, chưa làm tròn để xếp hạng. Ánh xạ tên concept vào
nhóm khảo sát là **family proxy do biên tập**, không phải nghiên cứu đo từng
concept. Không truyền điểm nhóm sang mọi chất liệu/phom/biến thể cùng tên gọi.
Nhóm ghi nhãn mâu thuẫn giữa Business Casual và Trendsetter/Fast Fashion không
được dùng để chấm `smart_casual`.

Mẫu thuận tiện và snowball qua Google Forms, tự khai báo, cho phép chọn nhiều
nhóm; không đại diện toàn quốc, không phải mức tăng trưởng xu hướng hoặc tỷ lệ
mặc trong chuyến du lịch. Thời điểm thu thập không được cung cấp. Bài có phần
trăm trong văn xuôi không nhất quán; phép tính sử dụng số đếm đã đối chiếu trên
biểu đồ. Không dùng nhãn công khai “đang thịnh hành” cho từng concept.

Dùng cửa sổ **180 ngày từ ngày công bố** làm chính sách làm mới của ứng dụng,
không phải thời hạn có giá trị khoa học. Nguồn được dùng từ 08/10/2026 đến hết
06/04/2027; ngoài khoảng đó T = 0 với trạng thái trước công bố/hết hạn và cảnh
báo. `as_of` cho phép kiểm thử tái lập; mặc định lấy ngày hiện tại của server.

P/T không thuộc các trường client được phép nhập trong preview lượt ghé.
Tài liệu đối chiếu nguồn:
`output/research/dresscode-trend-20261210/trend-evidence-audit.json` ở workspace.

`Wolfari_Dresscode_3_tieu_chi_v13.json` dùng bộ ID khác. Phần tích hợp v13 có
policy P/T riêng, ánh xạ nhóm khảo sát được khai báo rõ và mã phiên bản cho hai
ID đổi tên; không chuyển điểm bằng phép so tên gần giống.

## Thời tiết và kiểm chứng

Luồng `outfitLibrary` hiện chưa nạp thời tiết đã xác thực. Khi W thiếu, dùng
mẫu số 0,8. Nhãn thời tiết trong metadata hoặc dữ liệu client không được coi
là đã xác thực. W được cung cấp hợp lệ vẫn là 1 hoặc 0,2 như bộ đánh giá cũ.

Kiểm thử cần bảo vệ công thức, dữ liệu 0 hợp lệ, nguồn hết hạn, định danh POI,
không suy tên, các ngưỡng coverage, BLOCK, thời lượng, khung giờ và thứ tự
score trước ID. Một concept có coverage thấp hơn nhưng đã qua ngưỡng phải có
thể đứng trước concept coverage cao hơn nếu S lớn hơn.

## Ví dụ kiểm thử

| Concept minh họa | P   | T   | W   | S    | S khi thiếu W |
| ---------------- | --- | --- | --- | ---- | ------------- |
| Áo dài           | 1,0 | 0,6 | 0,9 | 0,86 | 0,85          |
| Vintage Casual   | 0,9 | 0,8 | 0,9 | 0,87 | 0,8625        |
| Clean Fit        | 0,7 | 0,9 | 0,9 | 0,80 | 0,775         |

W = 0,9 ở đây là đầu vào giả định của phép tính. Bộ đánh giá thời tiết hiện có
chỉ cho 1 hoặc 0,2 theo khớp climate band; công thức mới tự nó không tạo ra độ
chi tiết thời tiết cao hơn.

## Kết quả kiểm chứng ngày 10/12/2026

- Bộ tính điểm và dữ liệu: 31 kiểm thử qua.
- Engine, preview và catalog: 133 kiểm thử qua.
- Contract: 14 kiểm thử qua.
- Dịch vụ PostgreSQL cách ly: 46 kiểm thử qua ở lượt đầu; một kiểm thử còn kỳ
  vọng thứ tự ID cũ được cập nhật và chạy lại thành công. Không dùng database
  hoặc Plan của người dùng.
- Web repository, context, discovery và suggestions: 64 kiểm thử qua.
- TypeScript của Trip và Web, ESLint các file thay đổi, Prettier và kiểm tra
  đồng bộ năm module engine/catalog giữa backend và Web đều qua.

Tổng cộng 289 trường hợp liên quan đã qua qua các lượt chạy trên. Không chạy
toàn bộ test của workspace hoặc triển khai dịch vụ trong thay đổi này.
