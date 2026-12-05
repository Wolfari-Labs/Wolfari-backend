# Reports và evidence

Bản pack ban đầu chưa có report implementation PASS. Agent tạo reports Markdown theo run ID tại đây và cập nhật `../state/EVIDENCE_INDEX.md`; mỗi report dùng `../templates/EVIDENCE.md`.

Commit phần summary/assertions cần review, SHA/hashes và locator của raw output. Raw logs/data/graph/DB dump không đưa vào Git; dùng `.local/dss/runs/<run-id>/` hoặc artifact storage đã có cấu hình. CI artifacts có retention thì ghi thời hạn/recipe tái lập; handoff dài hạn không chỉ dựa vào một URL sắp hết hạn.

Test trips dùng môi trường cách ly và IDs test. Không xuất secrets, JWT, dữ liệu người dùng thật, URLs chứa token hoặc raw Plan. Secret references không được biến thành secret values trong report.

Report cũ bất biến về ý nghĩa: không đổi FAIL thành PASS sau khi sửa code; tạo run/report mới có supersedes và giữ counterexample. Reuse report được phép khi input dependencies còn khớp, theo RESUME_PROTOCOL.
