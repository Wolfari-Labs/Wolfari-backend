#!/usr/bin/env bash
# Only on a NEW isolated recovery VM with outbound SMTP blocked and apps not installed/enabled.
set -euo pipefail
umask 077
if [[ ${EUID} -ne 0 || $# -ne 3 ]]; then
  echo 'Usage: sudo bash deployment/restore.sh /absolute/backup.age /absolute/age-key.txt RESTORE_EMPTY_PRODUCTION|RESTORE_EMPTY_TRIAL' >&2; exit 2
fi
case "$3" in
  RESTORE_EMPTY_PRODUCTION) project=wolfari-production ;;
  RESTORE_EMPTY_TRIAL) project=wolfari-trial ;;
  *) exit 2 ;;
esac
[[ "$1" = /* && "$2" = /* && -f "$1" && -f "$2" ]] || exit 2
[[ ! -e /etc/wolfari && ! -e /etc/wolfari-restored ]] || { echo 'Config exists; refusing overwrite.' >&2; exit 3; }
[[ $(docker info --format '{{.DockerRootDir}}') == /var/lib/docker ]] || exit 3
for environment in wolfari-production wolfari-trial; do
  [[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$environment") ]] || { echo 'Containers exist; use a fresh recovery VM.' >&2; exit 3; }
  for volume in "${environment}_postgres_data" "${environment}_rabbitmq_data" "${environment}_minio_data"; do
    if docker volume inspect "$volume" >/dev/null 2>&1; then echo 'Volume exists; refusing overwrite.' >&2; exit 3; fi
  done
done
command -v age >/dev/null
# Scratch is private; failed restore retains evidence and does not start any services.
scratch=$(mktemp -d /var/tmp/wolfari-restore.XXXXXXXX)
age -d -i "$2" -o "$scratch/backup.tar" "$1"
python3 - "$scratch" "$project" <<'PY'
import json, pathlib, sys, tarfile
scratch = pathlib.Path(sys.argv[1])
with tarfile.open(scratch / 'backup.tar') as archive:
    members = archive.getmembers()
    for member in members:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or '..' in path.parts or not path.parts or path.parts[0] not in {'postgres','rabbitmq','minio','config'}:
            raise SystemExit('Unsafe archive path')
        if not (member.isdir() or member.isreg()):
            raise SystemExit('Links/devices are not supported in this backup')
    def safe_owned(member, destination):
        checked = tarfile.data_filter(member, destination)
        return checked.replace(uid=member.uid, gid=member.gid, uname=None, gname=None)
    archive.extractall(scratch / 'data', members=members, filter=safe_owned)
config = scratch / 'data' / 'config'
marker = json.loads((config / 'trial-instance.json').read_text())
expected = {'wolfari-production': 'single-host-production', 'wolfari-trial': 'single-host-trial'}
if marker.get('project') != sys.argv[2] or marker.get('profile') != expected[sys.argv[2]]:
    raise SystemExit('Wrong project or deployment profile')
if not (config / 'backup-manifest.json').is_file() or not all(
        (scratch / 'data' / name).is_dir() for name in ['postgres', 'rabbitmq', 'minio']):
    raise SystemExit('Incomplete backup')
PY
for name in postgres rabbitmq minio; do
  [[ -d "$scratch/data/$name" ]] || exit 4
  volume="${project}_${name}_data"
  docker volume create --label "com.docker.compose.project=$project" --label "com.docker.compose.volume=${name}_data" "$volume" >/dev/null
  destination=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  [[ "$destination" = "/var/lib/docker/volumes/$volume/_data" ]] || exit 4
  cp -a -- "$scratch/data/$name/." "$destination/"
done
[[ -f "$scratch/data/config/trial-instance.json" ]] || exit 4
cp -a -- "$scratch/data/config" /etc/wolfari-restored
echo "RESTORED OFFLINE. Private scratch retained at $scratch; remove only after validation."
echo 'Review manifest/pinned images and owner UIDs. Do not start apps or SMTP. Config is /etc/wolfari-restored, not active.'
echo 'Validate recovery, install config with restricted permissions, then explicitly approve writers/email delivery.'
