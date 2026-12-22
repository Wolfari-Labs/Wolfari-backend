#!/usr/bin/env bash
# Cold, encrypted snapshot of all volumes + keys. Never run this against another project.
set -euo pipefail
umask 077
if [[ ${EUID} -ne 0 || $# -ne 2 ]]; then
  echo 'Usage: sudo bash deployment/backup.sh /absolute/output.age age1PUBLIC_RECIPIENT' >&2; exit 2
fi
output=$1
recipient=$2
[[ "$output" = /* && "$output" = *.age && ! -e "$output" && ! -e "$output.partial" && "$recipient" = age1* ]] || exit 2
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$repo"
export PATH=/usr/local/bin:/opt/node24/bin:/usr/bin:/bin WOLFARI_CONFIG_DIR=/etc/wolfari
command -v age >/dev/null
exec 9>/run/lock/wolfari-release.lock
flock -n 9 || { echo 'Another backup or deployment is running.' >&2; exit 3; }
node "$repo/scripts/trial.mjs" check
project=$(node --input-type=module -e 'import {checkMarker,configDirectory} from "./scripts/trial.mjs"; console.log((await checkMarker(configDirectory())).project)')
[[ "$project" == wolfari-trial || "$project" == wolfari-production ]] || exit 3
compose=(docker compose --project-name "$project" --env-file /etc/wolfari/.env -f "$repo/infrastructure/docker-compose.yml" -f "$repo/deployment/compose.trial.yml")
volumes=("${project}_postgres_data" "${project}_rabbitmq_data" "${project}_minio_data")
for volume in "${volumes[@]}"; do
  [[ $(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "$volume") == "$project" ]] || exit 3
done
image=$("${compose[@]}" images -q postgres)
[[ -n "$image" ]] || exit 3
# Persist image/source manifest inside encrypted config snapshot, never log env values.
mapfile -t containers < <("${compose[@]}" ps -q postgres rabbitmq minio)
[[ ${#containers[@]} -eq 3 && -f "$repo/../release-manifest.json" ]] || { echo 'Missing release manifest or infrastructure containers.' >&2; exit 3; }
node -e 'const fs=require("fs");const cp=require("child_process");const images=cp.execFileSync("docker",["inspect","--format","{{.Name}} {{.Image}}",...process.argv.slice(1)],{encoding:"utf8"}).trim();const release=JSON.parse(fs.readFileSync("../release-manifest.json","utf8"));fs.writeFileSync("/etc/wolfari/backup-manifest.json",JSON.stringify({at:new Date().toISOString(),images,release},null,2),{mode:0o600});' "${containers[@]}"
systemctl is-active --quiet wolfari.target || { echo 'Refuse to resume a stopped application.' >&2; exit 4; }
resume_refresh=false
if systemctl is-active --quiet wolfari-dss-refresh.timer; then
  systemctl stop wolfari-dss-refresh.timer
  resume_refresh=true
fi
if systemctl is-active --quiet wolfari-dss-refresh.service; then
  if "$resume_refresh"; then systemctl start wolfari-dss-refresh.timer; fi
  echo 'Refresh in progress. Reschedule backup.' >&2; exit 4
fi
systemctl stop wolfari.target
if systemctl is-active --quiet 'wolfari@api-gateway' || pgrep -u wolfari -f 'dist/main.js' >/dev/null; then
  echo 'Application writers remain; aborting backup.' >&2; exit 4
fi
"${compose[@]}" stop postgres rabbitmq minio
for service in postgres rabbitmq minio; do
  [[ -z $("${compose[@]}" ps --status running -q "$service") ]] || exit 4
done
# Stream plaintext only to age. Mask the image's unused PGDATA volume with tmpfs.
# On failure services deliberately stay stopped; investigate before restarting.
docker run --rm --network none --read-only --user 0 --log-driver=none \
  --tmpfs /var/lib/postgresql/data:ro,nosuid,nodev,noexec,size=1m \
  -v "${volumes[0]}:/snapshot/postgres:ro" \
  -v "${volumes[1]}:/snapshot/rabbitmq:ro" \
  -v "${volumes[2]}:/snapshot/minio:ro" \
  -v /etc/wolfari:/snapshot/config:ro \
  --entrypoint tar "$image" -C /snapshot -cpf - postgres rabbitmq minio config \
  | age -r "$recipient" -o "$output.partial"
mv -- "$output.partial" "$output"
sha256sum -- "$output"
"${compose[@]}" up -d --no-build --no-recreate --wait --wait-timeout 180 postgres rabbitmq minio
systemctl start wolfari.target
for attempt in {1..30}; do
  if node "$repo/scripts/trial.mjs" health; then
    if "$resume_refresh"; then systemctl start wolfari-dss-refresh.timer; fi
    echo 'Encrypted backup complete; upload off-host and perform an isolated restore drill.'
    exit 0
  fi
  sleep 3
done
echo 'Backup encrypted, but application health did not recover. Inspect the journal.' >&2
exit 5
