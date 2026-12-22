# Kiểm tra Wolfari từ bên ngoài VPS

Workflow [Public HTTPS monitor](https://github.com/Wolfari-Labs/Wolfari-backend/actions/workflows/public-monitor.yml) dùng runner công khai của GitHub. Lịch dự kiến chạy vào phút 07, 22, 37, 52 mỗi giờ UTC trên nhánh mặc định `main`. Có thể chọn **Run workflow → main** để kiểm tra ngay. Từ checkout đã review, Node 24 cũng chạy được `node scripts/public-monitor.mjs`. Kiểm thử ngoại tuyến dùng `node --test scripts/public-monitor.test.mjs`.

Mỗi lượt chỉ gửi GET không đăng nhập đến `https://wolfari.thepiece.io.vn`. Kiểm tra TLS hợp lệ và thời gian còn lại ít nhất 14 ngày, cùng bundle JavaScript trên `/` và `/app`, nội dung bundle đúng kiểu, CSRF trả 401 JSON với `UNAUTHENTICATED`, `/health` và `/internal` trả 404. Không theo redirect, không nhận URL tùy ý và không in dữ liệu phản hồi. Mỗi yêu cầu có tối đa 8 giây. Khi gặp lỗi, đợi 3 giây rồi thử lại cả lượt đúng một lần. Lần hai vẫn lỗi thì job thất bại.

## Khi nhận cảnh báo

1. Xem nhãn lỗi của job. Đối chiếu từ mạng độc lập với `node scripts/public-monitor.mjs` và xem `wolfari status`, `wolfari health` cùng `wolfari errors` trên máy quản trị.
2. Với lỗi TLS, kiểm tra chứng chỉ ở biên và trạng thái proxy. Với lỗi bundle, so bản phát hành và tài nguyên thực. Với lỗi API hoặc đường dẫn riêng, kiểm tra Gateway và Caddy. Xem xét cả khả năng Cloudflare chặn riêng runner.
3. Nếu vừa triển khai, đối chiếu biên nhận và hướng dẫn [khôi phục](PAIRED_RELEASE.md#khi-có-lỗi) trước mọi hành động. Monitor chỉ báo lỗi, không tự sửa hoặc phát hành lại.

## Phạm vi và thông báo

Người vận hành cần kiểm tra [cài đặt thông báo GitHub Actions](https://github.com/settings/notifications) và xác nhận nhận cảnh báo thực tế. [GitHub gửi thông báo lịch chạy cho người sửa cron gần nhất](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#actor-for-scheduled-workflows). Workflow không cấu hình webhook, email riêng hoặc secret. Trạng thái job lỗi chưa chứng minh có người nhận thông báo.

[GitHub Actions có thể trì hoãn hoặc bỏ lượt chạy khi quá tải](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). Repo công khai có thể bị tắt lịch sau 60 ngày không hoạt động. Kiểm tra lần chạy gần nhất khi trực và sau khi đổi nhánh mặc định. Dùng kênh theo dõi độc lập nếu cần phát hiện cả trường hợp mất lịch.

Kiểm tra bên ngoài chỉ quan sát HTTPS công khai và chứng chỉ ở biên. Việc kiểm tra chứng chỉ origin, backup, queue, chức năng đăng nhập, luồng ghi và nhà cung cấp cần bằng chứng riêng.
