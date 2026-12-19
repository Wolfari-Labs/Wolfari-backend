# Linux AMD64 · Kiểm tra local ngày 18/12/2026

Phạm vi gồm thay đổi chưa commit từ Backend `5766328` và Web-new `025a19e`. Kết quả áp dụng cho mã đã thử ở máy phát triển. Chưa có hai SHA mới hoặc artifact GitHub để duyệt. Xem [hướng dẫn VPS](../WOLFARI_VPS_DEPLOY.md) và [phiếu nghiệm thu](../WOLFARI_MANUAL_CHECKLIST.md).

| Hạng mục | Kết quả | Bằng chứng và giới hạn |
| --- | --- | --- |
| Backend Windows | PASS | ESLint, TypeScript qua build, unit 273 tệp, 3.629 đạt và 3 bỏ qua. |
| Backend Linux AMD64 | PASS | Docker Node 24.24.0, pnpm 10.34.5, cài frozen mới, build 7 ứng dụng và 4 package. Unit 273 tệp, 3.630 đạt và 2 bỏ qua. |
| Hợp đồng | PASS | `contracts:lint`, `contracts:check`, `contracts:rest`, `contracts:test`. Có 193 method/path, 7 bài REST và 126 bài contracts. Các nhóm có thể trùng với unit. |
| Web-new | PASS | Windows format, lint, typecheck, 737/737 bài trong 72 tệp. Linux AMD64 pnpm 12.18.0 cài frozen, kiểm tra 30 module API, build API yêu cầu xác minh email. Vite có cảnh báo kích thước chunk. |
| Native Linux | PASS | Nạp pg, Argon2 hash/verify, Sharp tạo PNG ở Identity, Trip và Finance, DuckDB truy vấn trong bộ nhớ. Thử riêng INSTALL và LOAD extension postgres, chưa nhập dữ liệu vào VPS. |
| Trình duyệt | PASS | Chromium 151.0.7922.34 với dist Linux, 7 tiến trình Backend local trên Windows và Docker project riêng. Hai tài khoản tạm, xác minh qua Mailpit, khôi phục phiên, tạo chuyến, tìm POI trong 49 điểm và nhận lời mời. Đã dọn project thử. |
| Workflow và shell | PASS | actionlint 1.7.9 kiểm tra paired-release, contracts, CI và deploy Web-new, bỏ tích hợp ShellCheck/Pyflakes. `bash -n` các script trong deployment, infrastructure và scripts. Kiểm tra cú pháp 9 khối Bash và 1 khối PowerShell trong hướng dẫn VPS. |
| Quyền đọc runtime | PASS | UID 65534 trong container chạy được kiểm tra native và `node --check` cho 7 entrypoint của gói đã chuẩn bị, đọc được HTML và không có quyền ghi vào thư mục Backend hay HTML. |
| Compose | PASS | Mô hình trial và production có cổng loopback, volume riêng, không chạy Mailpit mặc định. Kiểm tra mặc định AMD64 và cấu hình ARM64 ở mức tĩnh. OSRM kiểm tra cả hai profile tùy chọn. |
| Gói và installer | PASS | 11 bài Linux trong 4 tệp liên quan. 8 bài Python bao gồm sai kiến trúc, v1 hoặc thiếu nền tảng, sai SHA, checksum, thiếu file, symlink, traversal, quyền và thêm asset. Với gói thử 3.004 tệp dùng hai SHA giả và output build Linux thật, thiếu phê duyệt bị từ chối. Hai lượt `--prepare` liên tiếp thành công trong container riêng không gắn thư mục máy chủ hay Docker socket. Không tạo current, không chạy migration. |
| Rollback | PASS mô phỏng | `bash deployment/test-release.sh` kiểm tra đổi bản, khôi phục khi smoke lỗi và schema không đổi, giữ dừng khi migration hoặc smoke sau đổi schema thất bại. systemd và HTTP được giả lập. |
| systemd | BLOCKED một phần | WSL thiếu docker.service. `systemd-analyze verify` qua khi cung cấp unit Docker giả tạm thời và bản sao unit mode 0644. Chưa khởi động các unit thật. |
| GitHub và VPS | NOT RUN | Chưa push, chạy Actions, SSH, kiểm tra quyền đọc liên repo, cấp approval, chuyển release, chạy migration production, kiểm tra reboot, HTTPS công khai hoặc phục hồi ngoại vi. |
| Mở public | BLOCKED | Cần CI đúng hai SHA, xác minh máy và MinIO Client, provider được duyệt, dữ liệu, backup/restore và nghiệm thu trên host. |

Lần kiểm tra format đầu tiên FAIL do bản sao dist tạm nằm trong test-results. Đã đối chiếu 208 tệp với dist Linux, chuyển chúng ra khỏi checkout và chạy lại thành công. Không chỉnh dạng mã nguồn để bỏ qua lỗi.

## Image và dữ liệu đã đối chiếu

Các digest trong Compose tham chiếu manifest đa nền tảng. Docker chọn image con bằng `linux/amd64`. Dưới đây là SHA-256 của image con đã đối chiếu trên registry.

| Image | Digest AMD64 |
| --- | --- |
| PostgreSQL 17.11-alpine3.24 | `sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3` |
| RabbitMQ 4.3.5-management-alpine | `sha256:109225ae255547cf13a89c6b7d72f8f78826e4f3fd00a1c8dfbad5bacad70a68` |
| OSRM v5.27.1 | `sha256:b1ca5d72da456e82f81b8732a095c2357b00710099efa844040d1eb40b4b5386` |

- Docker inspect trả về linux/amd64 cho các tham chiếu ghim digest ở trên và Mailpit chỉ dùng kiểm thử. MinIO build bằng Dockerfile dự án với cache BuildKit và tag thử riêng. Chạy `--version` xác nhận RELEASE.2025-09-07T16-13-09Z, commit `07c3a429bfed433e49018cb0f78a52145d4bedeb`, Go 1.24.6 linux/amd64. Chưa thử build hoàn toàn không cache trên OCI.
- Graph Driving local có 26 tệp, 4.137.607.800 byte. SHA-256 khớp 26/26 bản sao dự kiến và 4/4 tệp POI 2026-10-21.0. OSRM đang chạy local trả tuyến với quãng đường và thời gian dương. Cần kiểm tra lại từng tệp sau khi chuyển tới VPS.
- Kiểm tra lại ở Linux với `node scripts/check-release-native.mjs linux/amd64`, `python3 -I deployment/test-verify-release.py`, `bash deployment/test-release.sh` và `node scripts/trial-compose-check.mjs`. Chỉ workflow từ hai checkout sạch mới tạo bản ứng viên để phê duyệt.

---

# Single-host trial verification — 2026-11-11

> Historical evidence only. Main sync on 2026-11-16 imports Finance handover/bank transfer and Dress Code while preserving trial/Places. The counts and approvals below apply only to the original snapshot; rerun local gates for the merged pair. Public provider delivery, Linux systemd and encrypted off-host restore remain separate release gates.

See [main-sync verification](../docs/history/main-sync-2026-11-16.md) for the new pair and remaining blockers; the historical PASS counts below must not be reused as current approval.

Scope: local preparation only. Branch `feat/single-host-trial-deploy`, base `7b59158`. No commit/push/cloud/DNS/secrets/personal demo data changes.

## Evidence

- Node24.19.0 / pnpm10.34.5, Windows: full build (TypeScript), lint and unit gates; 2008 tests in136 files.
- Regression includes production profile fail-closed, loopback URL/target validation, SMTP auth/mandatory TLS/sender, exact registration allowlist, trusted proxy IP, Secure cookies and Origin/CSRF. Gateway HTTP regression uses a mocked upstream, not real Identity/DB.
- Disposable preflight tests cover new-directory refusal, secret generation/pairing, root-infra independence at app startup and mismatched ports. No personal `.env` or database used.
- Runtime dependency audit:0 high/critical/low,3 moderate stream-json advisories via MinIO. Full audit:4 moderate (adds minimatch via ESLint),0 high/critical/low. Audit exits1; not a clean security audit.
- Frozen-lockfile install and migration checksum validation; clean Linux/native installation still unverified.
- Static Compose model: loopback published ports, restart/log limits, project volumes, fixed broker hostname, no default Mailpit. No Docker daemon required for this check.
- Bash syntax: `bash -n` backup/restore through WSL. Runtime backup/restore NOT RUN.
- Source export/extract rehearsal:1602 files, all manifest SHA256 hashes matched, Linux scripts LF; export again after final edits. Working-tree manifest is not a release commit.
- Docker Linux engine became available. Sequential isolated integrations PASS/exit0: database33, Identity27, Trip/Plan39, Invitations19, Members19, Finance129, Finance lifecycle29 groups. Counts overlap; Members uses a Finance protocol fixture, whereas Finance lifecycle runs real Trip + Finance. Real storage/private-upload checks passed; provider payments remain simulated.
- Isolated Chromium acceptance PASS/exit0 in both dev (`20261111124234-658fa3db`) and built preview (`20261111124900-9e4b7090`): one scenario/17 business steps each, no skips/retries. Both source snapshots matched at completion. Backend tree SHA256 at test time: `6bf847b4db209c353296ecc07c34f1989f78bb540f3dde9ed5b67facf7de0de2` (documentation updates below occur after that snapshot).
- These tests use disposable local-profile infrastructure and Mailpit, not the production trial profile/external SMTP/public TLS. Test-only MOCK_FLIGHT/Finance notifications/outbox do not change disabled trial defaults. No personal demo stack was started or reset. See Web deployment README for failed-run history and test synchronization fixes.

## Blockers / not run

- Linux systemd verify/install/start/reboot, private MinIO policy behavior, external SMTP delivery, real hostname cookie/CSRF/HTTPS and upload NOT RUN.
- Encrypted backup/off-host recovery/numeric ownership/broker recovery/rollback drill NOT RUN. Shell syntax is not recovery evidence.
- Container/OS vulnerability scan NOT RUN. Existing pinned images and source-built MinIO need validation on Linux.
- Local technical G1 checks pass, with moderate-advisory risk review still required. Public launch remains BLOCKED until G0–G3 in the workspace runbook pass. Membership lifecycle integration prerequisite now passes; its trial default remains false until explicitly enabled and tested on the private VM. Finance payments/outbox/notification and MOCK_FLIGHT worker remain disabled.

## Reproduce

From Backend: `corepack pnpm install --frozen-lockfile`, `corepack pnpm build`, `corepack pnpm lint`, `corepack pnpm test --maxWorkers=2`, `corepack pnpm audit --prod`, `corepack pnpm audit`, `node scripts/trial-compose-check.mjs`.

Read `../../HUONG_DAN_DEPLOY_WOLFARI_GOOGLE_CLOUD.md` for operator commands and isolated integration/VM gates. Do not run personal-demo reset or trial migrations against the wrong environment.
