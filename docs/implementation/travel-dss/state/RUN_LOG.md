# Nhật ký thực thi

checkpoint_id: NONE. File ban đầu chưa ghi command implementation nào đã chạy.

## Entry format

`timestamp | run_id | phase/task | target fingerprint | action | outcome | evidence ref | next action`

Kèm command thực đã chạy trong report liên kết, không ghi secret inline. Append các chuyển trạng thái có ý nghĩa và reconcile decisions; không log từng thao tác đọc file. UNKNOWN_OUTCOME phải có entry giải quyết sau, không sửa thành “chưa chạy” chỉ vì tool disconnect.

Authoring pack và kiểm cấu trúc tài liệu là công việc chuẩn bị; chúng không phải kết quả chạy pipeline, migration hoặc test sản phẩm.
