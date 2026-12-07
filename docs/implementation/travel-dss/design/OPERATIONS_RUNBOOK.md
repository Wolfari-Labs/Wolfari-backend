# Vận hành Travel DSS

## Chọn bản phát hành và target

Thao tác trên một release directory đã pin. Ghi Git SHA, fingerprint các file chưa commit, hash build, image digest, endpoint loopback, tên project/volume và người sở hữu target vào nhật ký. Ghi trước/sau từng lần migrate, activate, đổi graph hoặc rollback. Quyền chạy fixture local và quyền kích hoạt dữ liệu trên target phục vụ người dùng được ghi riêng trong [APPROVALS](../state/APPROVALS.md).

Trong các lệnh dưới, `TRAVEL_ENV` là đường dẫn tuyệt đối tới cấu hình Travel trên **đúng target**; `INTAKE` chứa `manifest.json`, `coverage.json` và bốn Parquet đã pin; `CANDIDATE` là version mới hoặc ID candidate đã đối chiếu. `RELEASE_MANIFEST` là manifest G3 trong Git. Dừng nếu một giá trị chưa được resolve. Bảo quản config, SQL URL, raw logs và khóa ngoài Git.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm trial:check
corepack pnpm dss:release:check --manifest "$RELEASE_MANIFEST"
corepack pnpm poi:snapshots --env "$TRAVEL_ENV"
```

`trial:check` dùng cấu hình `WOLFARI_CONFIG_DIR` (mặc định Linux `/etc/wolfari`). Ghi lại active ID, candidate ID/base, canonical catalog và input version, parser, boundary, OSM PBF, graph/profile và bản trước đó. Giữ cùng lúc active/candidate/rollback và dung lượng trống cần cho build. Mất source/graph local thì đối chiếu từng file với digest trước khi dùng một bản phục hồi.

## Build hoặc tiếp tục một candidate

Đối chiếu checksum file, các release và committed chunks. Giữ nguyên output directory/parameters khi resume cùng input fingerprint. Ghi output directory mới cho release đổi. Lệnh khôi phục local từ bộ nguồn đã ghim và các tham số intake thực tế nằm trong [P1 data runbook](../evidence/P1-DATA-RUNBOOK.md) và [data manifest](../evidence/P1-DATA-MANIFEST.json).

```sh
node scripts/poi/dss-intake.mjs --inputs "$INPUTS" --raw "$RAW_OVERTURE" --pbf "$PBF" --pbf-revision "$PBF_REVISION" --out "$INTAKE"
corepack pnpm dss:composite --intake "$INTAKE" --version "$CANDIDATE" --env "$TRAVEL_ENV"
corepack pnpm poi:gates "$CANDIDATE" --strict --intake "$INTAKE" --env "$TRAVEL_ENV"
```

Nguồn chính thức hỗ trợ hours chỉ được đưa vào bản intake mới khi receipt đã đối chiếu, với `--official-receipts`, `--official-sha256` và `--as-of`. Giữ raw/status, fetched_at gốc, dữ liệu ngoài sáu vùng và region null. Build có thể tiếp tục từ progress của bản inactive. Kiểm `poi_snapshots.manifest`, tham số input và status trước retry; candidate từ active khác cần build lại phần phụ thuộc. Exit code của strict gate phải bằng 0.

## Lập lịch và kiểm jobs

CLI một lượt giữ job state ở SQLite. Lệnh `tick` gọi các nguồn release và các URL chính thức trong registry khi đến hạn. Weekly check lưu Overture release và checksum upstream của Geofabrik vào history để operator pin release mới. Trước khi chọn PBF mới, kiểm SHA-256 của dữ liệu tải. Job official lưu kết quả và các lần thử theo khóa, nguồn và revision. Hours có bằng chứng đến hạn sau 30 ngày, unknown/reachable sau 7 ngày. Thất bại tạm thời tối đa ba lần thử lại có backoff; đọc `state`, `next_try`, `attempts`, `reason` và `fetched_at` để phân loại. Với nguồn đã BLOCKED, xem lý do và điều khoản trước khi tạo revision mới. Dùng lại SQLite đang có sau crash.

```sh
node scripts/poi/dss-refresh.mjs status "$JOB_STATE"
node scripts/poi/dss-refresh.mjs tick "$JOB_STATE"
node scripts/poi/dss-refresh.mjs status "$JOB_STATE"
```

Timer Linux chạy mỗi giờ để nhận các việc đã đến hạn. G3 local dùng process con với SQLite riêng. Timer production chưa được cài trong bàn giao này. Với host single-host đã được ủy quyền, dùng tài khoản quản trị cài đúng hai unit sau khi release directory và Node khớp unit.

```sh
install -m 0644 deployment/wolfari-dss-refresh.service deployment/wolfari-dss-refresh.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now wolfari-dss-refresh.timer
systemctl list-timers wolfari-dss-refresh.timer
systemctl show wolfari-dss-refresh.service -p Result -p ExecMainStatus
journalctl -u wolfari-dss-refresh.service --since yesterday --no-pager
systemctl disable --now wolfari-dss-refresh.timer
```

`/var/lib/wolfari-dss-refresh` giữ `jobs.sqlite`, `releases.sqlite` và reports theo hash. Kiểm lần thành công và lần thử gần nhất riêng; `verified_at` và `fetched_at` bảo toàn khi nguồn lỗi. Khôi phục cả SQLite khi writer đã đóng hoặc dùng SQLite online backup nhất quán. `status` không phát network request. Kiểm chứng kill/resume bằng `node --test scripts/dss/resilience/jobs.test.mjs scripts/dss/resilience/releases.test.mjs`.

## Diễn tập trong môi trường cách ly

```sh
corepack pnpm dss:test
corepack pnpm dss:integration:test
corepack pnpm dss:acceptance --config "$LOCAL_ACCEPTANCE_CONFIG"
corepack pnpm dss:resilience:test
```

Resilience tạo fixture mới, container PostgreSQL tmpfs riêng trên cổng ngẫu nhiên và các Compose project riêng cho Plan/Travel. Set `DSS_ROLLBACK_WORKTREE` tới bản G2 đã build và giữ được `apps/travel-intelligence-service/dist` cùng các build `packages/*/dist` và dependency cục bộ. Harness kiểm fingerprint trước và sau khi chạy bản cũ. PostgreSQL image cho rehearsal phải có local, xem `node scripts/dss/resilience/rehearse.mjs --help`. Six-region acceptance cần config riêng với clone PostgreSQL và graph self-host có label đúng, cùng output mới để tránh ghi đè receipt. Ghi hash, tài nguyên, start/end và các giới hạn như trong [command registry](../COMMANDS.md).

## Migrate và publish có CAS

Trên target đã duyệt, `trial:migrate` áp mọi migration còn thiếu của các service do trial quản lý. Xác nhận trước các service/DB nằm trong phạm vi maintenance. Kiểm `schema_migrations` trên đúng DB, SHA256SUMS và forward manifest. Nếu phiên bị gián đoạn, đọc receipt và pointer trước khi thực hiện tiếp. Ghi lại current active thật và so với `candidate.manifest.base_active_snapshot_id` trước publish.

```sh
corepack pnpm trial:check
corepack pnpm trial:migrate
corepack pnpm poi:gates "$CANDIDATE" --strict --intake "$INTAKE" --env "$TRAVEL_ENV"
corepack pnpm poi:activate "$CANDIDATE" --intake "$INTAKE" --env "$TRAVEL_ENV"
corepack pnpm poi:snapshots --env "$TRAVEL_ENV"
corepack pnpm trial:health
```

Kiểm receipt bằng `SELECT id,previous_id,current_id,action FROM dss_snapshot_transitions ORDER BY id DESC LIMIT 5` trên Travel DB. Active đổi trước publish thì dừng và xây candidate tương thích. Sau HTTP health, chạy search/preview/validate bằng tài khoản và trip kiểm thử trên target đã cấp, kiểm response qua Travel gRPC, revision, route leg, thời gian và status. Với activation/deploy timeout, đọc active, receipt, artifact và config đang chạy trước khi retry.

## Graph, code và Plan khi rollback

Giữ image, graph file set, config và artifact trước/candidate tách biệt. [Manifest graph](../evidence/P1-07-graph.sha256) có ba cột digest/bytes/tên, profile DRIVING đã ghim trong [provider smoke](../evidence/P1-07-smoke.json). Kiểm 26 file trước mount read-only. Đối chiếu cổng loopback, `OSRM_URL`, `OSRM_DRIVING_GRAPH_REVISION` và `OSRM_DRIVING_PROFILE_REVISION` cùng nhau. Một cặp revision xác định namespace của cache. Walking/cycling cần endpoint và revisions riêng để công bố hỗ trợ.

Lệnh recovery cho graph G1 giữ nguyên nguồn, kiểm cả checksum/size và cho phép chạy lại với đúng marker. `GRAPH_SOURCE` là thư mục chỉ đọc của bản đã pin, `GRAPH_RECOVERY` là thư mục đích mới trên ổ còn đủ chỗ hoặc đúng thư mục đã có marker cùng revision. Giữ receipt số file, bytes, copied/reused và định danh storage; bản sao cùng máy có độ bền LOCAL_ONLY.

```sh
python -B scripts/dss/release/recover_graph.py --source "$GRAPH_SOURCE" --target "$GRAPH_RECOVERY" --manifest docs/implementation/travel-dss/evidence/P1-07-graph.sha256 --revision 376b39165c6e937364f238444dcc3b07a7ebe270ff88318aacc719f2d49150a1
```

Dừng rollout khi strict gate fail, CAS stale, migration checksum sai, RPC lỗi, kết quả FEASIBLE vi phạm invariant, hoặc Plan/receipt sau Apply khác preview. Dùng previous artifact/config đã lưu, kiểm digest trước khi đổi release directory. Với single-host dùng unit `wolfari@travel-intelligence-service.service`; các app khác chỉ restart khi artifact của chúng đổi. Đặt `DSS_CAPABILITIES_ENABLED=false` trong Travel env và restart Travel để disable DS02 và phần route của DS04. Plan CRUD tiếp tục qua Trip, DS04 giữ temporal fallback. Bật lại bằng `true` khi RPC/canary đã kiểm.

```sh
corepack pnpm poi:activate "$PREVIOUS_ID" --rollback-from "$CURRENT_COMPOSITE_ID" --env "$TRAVEL_ENV"
corepack pnpm poi:snapshots --env "$TRAVEL_ENV"
systemctl restart wolfari@travel-intelligence-service.service
corepack pnpm trial:health
corepack pnpm poi:prune --dry-run --env "$TRAVEL_ENV"
```

Dùng cặp graph/profile và URL trước đã xác minh, rồi chạy truy vấn mới và so revision/key của provider evidence. Đọc lại Plan đã Apply, receipt, proposal evidence và idempotency outcome bằng chính ID trước rollback. Giữ schema additive và lịch sử Plan. Retention/prune chỉ sau khi đã kiểm các tham chiếu và bản khôi phục. Quy trình backup/restore toàn host, gồm yêu cầu fresh VM, được mô tả tại [deployment](../../../../deployment/README.md). Độ bền ngoài máy và khả năng dựng lại chính xác graph phụ thuộc bản sao thực sự đã kiểm.

## Quan sát sự cố

Travel ghi JSON qua StructuredLogger theo operation và correlation ID, latency, mode, counts, cutoff và revision. Theo dõi riêng lỗi queue, provider, validation fallback và Apply conflict/replay từ HTTP/RPC và receipt. Tổng hợp theo operation, mode, status; lưu correlation ID để tra một request. So sánh `scheduled_checked`, `scheduled_conditional`, `unplaced`, `missing_legs` với cùng candidate/graph. Đối chiếu log source failures và tuổi evidence theo vùng, field và source. Thu raw log vào artifact local hạn chế quyền, xuất report đã lọc.

Với outage, kiểm HTTP từ `trial:health`, sau đó dùng request DS02/DS04 đã được xác thực để phân biệt lỗi Travel RPC với lỗi OSRM. Nếu OSRM mất, có thể dùng stale route cùng revision trong giới hạn policy; nếu thiếu route thì giữ reason. Khi Travel mất, Trip giữ overlap và báo `TRAVEL_UNAVAILABLE` cho phần unchecked. Sau khôi phục, kiểm provider và preview mới, đọc Plan cũ và đối chiếu counts cùng version. HTTP liveness riêng lẻ chưa chứng minh khả năng gRPC.
