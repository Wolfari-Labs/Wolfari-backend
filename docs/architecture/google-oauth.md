# Google OAuth — Backend và bàn giao Web-new

Backend cung cấp API003 đăng nhập Google, API170 xác thực lại và API169 liên kết Google. Hợp đồng đầy đủ ở [Identity OpenAPI](../api/identity.openapi.yaml); kết quả kiểm chứng phải đọc ở [Identity validation](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/docs/architecture/identity-validation.md). Web-new có nút đăng nhập, callback và thao tác liên kết trong Hồ sơ. Native Google Sign-In trên mobile, unlink Google và sử dụng reauth cho API015/API163 chưa thuộc phạm vi này.

## Cấu hình Identity

Nếu đã tạo OAuth client ở Google Cloud Console, sử dụng client hiện có loại **Web application** và đối chiếu redirect URI. Không cần tạo lại client. Nếu chưa có, tạo Web application client và khai báo URI callback của Web. [Tài liệu Google về Web server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) mô tả loại client và quản lý thông tin xác thực.

Đặt các giá trị vào cấu hình riêng của `identity-service`, không vào cấu hình frontend:

```dotenv
GOOGLE_OAUTH_CLIENT_ID=<client-id>.apps.googleusercontent.com
GOOGLE_OAUTH_CLIENT_SECRET=<client-secret>
GOOGLE_OAUTH_REDIRECT_URIS=http://127.0.0.1:5173/auth/google/callback
```

Khi chạy `corepack pnpm dev` ở chế độ development, launcher ưu tiên nhóm biến Google trong `apps/identity-service/.env`. Nếu nhóm này trống, launcher lấy ba biến chính từ `.env` ở thư mục gốc và chỉ truyền cho Identity. Cấu hình thiếu ở một nguồn sẽ báo lỗi. Launcher không ghép ID của nguồn này với secret của nguồn khác. Demo, test tự động và production dùng cấu hình riêng.

Web-new dùng đường dẫn `/auth/google/callback` trên origin hiện tại. Ví dụ trên áp dụng khi Web chạy cổng 5173 và Google Cloud đã cho phép URI tương ứng. `redirect_uri` trong authorize request, request API003/API169/API170, allowlist và Google Console phải trùng chính xác, gồm scheme, hostname, port, path và dấu `/` cuối. Nhiều URI trong allowlist phân cách bằng dấu phẩy. Không dùng wildcard hoặc thay `127.0.0.1` bằng `localhost` giữa một flow.

Production đặt đầy đủ cấu hình này trong `/etc/wolfari/apps/identity-service/.env`:

```dotenv
WEB_ORIGIN=https://wolfari.thepiece.io.vn
GOOGLE_OAUTH_CLIENT_ID=<client-id>.apps.googleusercontent.com
GOOGLE_OAUTH_CLIENT_SECRET=<client-secret>
GOOGLE_OAUTH_REDIRECT_URIS=https://wolfari.thepiece.io.vn/auth/google/callback
```

`WEB_ORIGIN` phải có ở **identity-service** và khớp origin của Web, đồng thời Gateway giữ `WEB_ORIGIN` tương ứng. Tất cả URI production phải là HTTPS cùng origin đó. Backend từ chối cấu hình thiếu một phần; để tắt hoàn toàn, bỏ mọi biến `GOOGLE_OAUTH_*`. Khi tắt, API003/API169 và nhánh Google API170 trả 404; xác thực lại bằng mật khẩu vẫn dùng được. `IDENTITY_REGISTRATION_MODE` và allowlist vẫn kiểm soát việc tạo tài khoản Google mới.

`GOOGLE_OAUTH_TOKEN_URL` và `GOOGLE_OAUTH_CERTS_URL` chỉ nhận HTTP loopback khi `NODE_ENV=test`. Không đưa client secret, authorization code, ID token, access/refresh token hay PKCE verifier vào Git, URL phân tích, log hoặc screenshot. Client ID có thể cung cấp cho Web. Client secret chỉ thuộc Identity.

Sau khi sửa cấu hình, chạy kiểm tra cấu hình của môi trường đang dùng và khởi động lại đúng tiến trình. Với VPS xem [runbook triển khai](https://github.com/Wolfari-Labs/Wolfari-backend/blob/51cd1e283019aded1eb4362758ce92441e9b0847/WOLFARI_VPS_DEPLOY.md); cấu hình hợp lệ và khởi động thành công chưa phải nghiệm thu OAuth thật.

## Hợp đồng và hành vi

| API                                | Input JSON                                                                                                 | Kết quả chính                                                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/auth/google`         | `code`, `redirect_uri`, `code_verifier`                                                                    | `200 data` như password login: access token, session và profile. Web nhận refresh token bằng cookie HttpOnly; mobile nhận trong JSON.           |
| `POST /api/v1/auth/reauthenticate` | Đúng một trong `{password}` hoặc `{google_code, code_verifier, redirect_uri}`; kèm Bearer access token.    | `200 data.reauthentication_token`, `data.expires_at`. Token sống 5 phút, gắn user và session family. Google reauth phải đúng `sub` đã liên kết. |
| `POST /api/v1/me/oauth/google`     | `code`, `redirect_uri`, `code_verifier`, `reauthentication_token`; kèm Bearer access token của cùng phiên. | `200 data` là profile hiện tại. Không đổi email của hồ sơ.                                                                                      |

Google mới có email đã xác minh được tạo cùng user, OAuth account và session trong một transaction. Google đã liên kết được nhận diện theo `sub`, không theo email. Nếu email trùng user chưa liên kết, API003 trả `409 STATE_CONFLICT`, `details.reason=GOOGLE_LINK_REQUIRED`, không tự gắn tài khoản. Một Google identity chỉ thuộc một user; một user chỉ có một Google link. Liên kết trùng hoặc identity thuộc user khác trả 409.

Code sai/hết hạn, ID token không hợp lệ, email chưa xác minh, user không `ACTIVE` hoặc reauth không hợp lệ trả 401. Lỗi kết nối Google hoặc Google 5xx trả 503, không tạo user dở dang. Redirect ngoài allowlist, code rỗng/quá 2048 ký tự, verifier không khớp `^[A-Za-z0-9._~-]{43,128}$`, input thừa/thiếu hoặc trộn hai cách reauth trả 400. Gateway giới hạn theo IP: API003 10/phút, API170 5/15 phút, API169 10/15 phút; vượt giới hạn trả 429.

Reauth không tạo phiên mới và không thay Bearer access token. Không gửi reauth token vào header Authorization. Cả token reauth và access token vẫn phải thuộc phiên chưa thu hồi khi dùng API169. Google-only user đăng nhập email/password nhận 401 chung cho đến khi có mật khẩu.

Profile của Self có `has_password`. Khi là false, tạo mật khẩu đầu tiên bằng `POST /api/v1/me/password` với `reauthentication_token` lấy từ Google API170 và `new_password`. API này không thay mật khẩu đã có (`409`, `PASSWORD_ALREADY_SET`), giới hạn 5 lần/15 phút và thu hồi mọi phiên như đổi mật khẩu. `POST /me/password-change` trên tài khoản chưa có mật khẩu trả 401 với `PASSWORD_NOT_SET`; đăng nhập không trả lý do này. Quên mật khẩu qua email vẫn dùng được cho tài khoản chỉ có Google.

## Bàn giao Web-new

Đặt `VITE_GOOGLE_OAUTH_CLIENT_ID` khi build Web-new bằng Client ID công khai của Identity. Biến Actions phải có ở repo Backend cho gói chung và ở repo Web-new cho bản build độc lập. Khi thiếu biến hoặc đang dùng mock, Web ẩn nút. Với callback thử đã đăng ký ở cổng 53682, chạy Web trên `http://127.0.0.1:53682`, đặt cùng origin ở Gateway và base URL cho link email, đồng thời thêm URI callback tương ứng vào allowlist local của Identity. Không khởi động cùng lúc helper Google thật trên cổng này.

Trước khi phát hành chung, đồng bộ kiểu dữ liệu với bản Backend chứa ba API mới. Trong `Wolfari-web-new`, chạy `node scripts/gen-api.mjs --only=identity`, kiểm tra thay đổi của `identity.ts` và `source-manifest.json`, rồi chạy `node scripts/gen-api.mjs --check`. Nếu hai repo không nằm cạnh nhau, đặt `WOLFARI_BACKEND_DIR` trỏ tới thư mục Backend. Workflow [paired-release](../../.github/workflows/paired-release.yml) kiểm tra toàn bộ hợp đồng trước khi build Web-new.

1. Tạo `state` và `code_verifier` ngẫu nhiên bằng Web Crypto cho từng lần đăng nhập/liên kết. Tính `code_challenge=BASE64URL(SHA256(code_verifier))`, bỏ padding. Giữ thông tin flow tạm trong session của tab; không lưu token Wolfari vào localStorage. Phân biệt mục đích `login`, `reauth` và `link`, không cho callback tự đổi mục đích.
2. Điều hướng đến `https://accounts.google.com/o/oauth2/v2/auth` với `client_id`, `redirect_uri`, `response_type=code`, `scope=openid email profile`, `state`, `code_challenge`, `code_challenge_method=S256`. Chỉ cần thông tin đăng nhập cơ bản; không cần xin quyền Drive/Gmail hay Google refresh token.
3. Callback kiểm tra lỗi/huỷ từ Google và đối chiếu `state` với flow đang chờ **trước khi** gọi API. State thiếu/sai/đã tiêu thụ thì dừng. Lấy verifier đã lưu cho flow đó, tiêu thụ dữ liệu callback một lần và xóa query code khỏi lịch sử URL. Không tải script phân tích hay tài nguyên bên thứ ba trong trang callback chứa code. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) mô tả state, callback và kiểm tra danh tính.
4. Flow login gửi bộ ba lên API003 với `credentials: 'include'`. Giữ access token và `session_id` trong bộ nhớ ứng dụng; phục hồi phiên dùng cookie/CSRF như password login. Khi đăng xuất dùng flow hiện có.
5. Khi nhận `GOOGLE_LINK_REQUIRED`, đăng nhập bằng mật khẩu rồi chọn **Hồ sơ → Liên kết Google**. Web bắt đầu yêu cầu Google mới, đối chiếu user hiện tại sau callback rồi mới hỏi mật khẩu Wolfari. Web gọi API170 và gửi ngay mã Google mới cùng token xác thực lại lên API169. Mật khẩu và token xác thực lại chỉ ở bộ nhớ. Không dùng lại mã từ lần đăng nhập bị trùng email.
6. Với user đã liên kết và cần Google reauth, bắt đầu flow riêng; callback gửi `google_code` cùng verifier/URI lên API170. Mã dùng để reauth không được dùng lại cho API169. Nếu cần liên kết, tài khoản đó phải chưa có Google link và cần phương thức xác thực lại hợp lệ.
7. Sau API169 thành công, hiển thị trạng thái theo `profile.google_linked`. Login, refresh, đọc và cập nhật hồ sơ đều có trường này. Nghiệm thu AC-ID01 bằng cách đăng xuất rồi đăng nhập Google và kiểm tra `profile.id` đúng user đã đăng nhập bằng email/password.

Frontend không nhận token do Google trả trực tiếp để gửi lên API003; hợp đồng này nhận authorization code cùng PKCE verifier. Không hiển thị message “đã liên kết” chỉ từ việc email giống nhau.

## Kiểm chứng và nghiệm thu thật

Chạy `corepack pnpm identity:test` để kiểm tra tự động. Integration dùng Google giả với token/certs endpoint trên loopback và khóa RSA sinh riêng trong test. Gateway, Identity, PostgreSQL, RabbitMQ và Mailpit chạy thật trong môi trường cô lập.

Để kiểm tra **Web-new với Google thật**, build Backend và Web-new API với Client ID công khai khớp Identity. Chạy `node scripts/paired-smoke.mjs --google-live` ở Backend, trên máy cá nhân với Docker local và cổng 53682 trống. Mở [Web-new local](http://127.0.0.1:53682/login) sau khi có dòng READY. Chọn **Tiếp tục với Google**, tải lại trang sau khi đăng nhập rồi đăng xuất. Trong năm phút, script đối chiếu tài khoản đã xác minh, bản ghi OAuth, phiên được làm mới và thu hồi trong PostgreSQL tạm. Client secret chỉ được đưa vào môi trường tiến trình Identity. Script tự dọn project Docker, không ghi vào database phát triển hoặc VPS.

Nếu không có `--google-live`, script chạy Chromium tự động với Mailpit. Cung cấp cùng `VITE_GOOGLE_OAUTH_CLIENT_ID` khi build Web và khi gọi script để chạy thêm các tình huống Google giả lập. Khi không có Client ID ở cả hai bước, script kiểm tra nút Google bị ẩn và tiếp tục các luồng email.

Để thử riêng API003 với Google thật, dùng Docker và một tài khoản thử được Google Cloud cho phép.

1. Trong cùng OAuth Web client, thêm `http://127.0.0.1:53682/auth/google/callback` vào **Authorized redirect URIs**. Giữ callback production. Không đưa URI loopback vào allowlist production.
2. Đặt ID và secret trong file local như trên. Sau khi cài dependency, chạy `corepack pnpm build` rồi `node scripts/identity-integration.mjs --google-live`.
3. Khi terminal báo READY, mở [trang kiểm tra](http://127.0.0.1:53682/start) trong vòng 5 phút. Chọn **Tiếp tục với Google** và đăng nhập bằng tài khoản thử. Trang chỉ dùng được cho một lần cấp quyền.
4. Kiểm tra kết quả PASS trong terminal. Công cụ tự tạo state và PKCE S256, đổi code qua Gateway, kiểm tra cookie HttpOnly, đối chiếu profile với `GET /me` và xác nhận đúng một bản ghi Google trong `oauth_accounts`. Cổng callback chỉ mở trên loopback. Hết thời gian hoặc xong thao tác, công cụ dọn stack và dữ liệu thử. Nếu cần thử lại, chạy lại lệnh với `--google-live`.

Bước này chỉ xác nhận API003 trên backend local. Nghiệm thu giao diện Web-new, refresh, logout và liên kết chủ động bằng tài khoản thật cần thực hiện riêng trên Web-new bằng đúng origin của bản phát hành.
