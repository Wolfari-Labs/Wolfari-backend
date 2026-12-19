#!/usr/bin/env bash
# Offline integration of the production wrapper with stubbed ssh/sftp only.
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -f -- "$dir"/{release.tar.gz,summary,ssh,sftp,calls,log}; rmdir -- "$dir"' EXIT
export ARCHIVE="$dir/release.tar.gz" GITHUB_STEP_SUMMARY="$dir/summary" CALLS="$dir/calls"
export PIN_MATCH=true ACCOUNT=deploy SSH_KEY=fixture-key HOST_KEYS='fixture.invalid ssh-ed25519 fixture-host'
TARGET=fixture.invalid
export GITHUB_SHA WEB_SHA DIGEST
GITHUB_SHA=$(printf 'a%.0s' {1..40})
WEB_SHA=$(printf 'b%.0s' {1..40})
printf 'fixture' > "$ARCHIVE"
DIGEST=$(sha256sum "$ARCHIVE" | cut -d' ' -f1)
cat > "$dir/sftp" <<'SFTP'
#!/usr/bin/env bash
set -eu
[[ $* == *'StrictHostKeyChecking=yes'* && $* == *'UserKnownHostsFile='* && $* == *'-b -'* ]]
[[ $(cat) == "put $ARCHIVE /srv/wolfari/incoming/$DIGEST.tar.gz" ]]
echo sftp >> "$CALLS"
echo fixture-leak
exit "${SFTP_RC:-0}"
SFTP
cat > "$dir/ssh" <<'SSH'
#!/usr/bin/env bash
set -eu
[[ $* == *'StrictHostKeyChecking=yes'* && $* == *'UserKnownHostsFile='* ]]
[[ ${!#} == "sudo -n /srv/wolfari/bin/install-release.sh /srv/wolfari/incoming/$DIGEST.tar.gz $DIGEST $GITHUB_SHA $WEB_SHA" ]]
echo ssh >> "$CALLS"
echo fixture-leak >&2
echo "PASS app health; still verify SMTP delivery, storage permissions and public HTTPS"
echo "${MESSAGE:-}" >&2
if [[ ${SILENT:-0} == 0 ]]; then echo "WOLFARI_INSTALLED $DIGEST $GITHUB_SHA $WEB_SHA"; fi
exit "${SSH_RC:-0}"
SSH
chmod +x "$dir/ssh" "$dir/sftp"
export PATH="$dir:$PATH"
script=$(dirname "$0")/upload-candidate.sh
run_case() {
  : > "$CALLS"
  : > "$GITHUB_STEP_SUMMARY"
  local status=0
  bash "$script" > "$dir/log" 2>&1 || status=$?
  [[ $status == "$1" && $(paste -sd, "$CALLS") == "$2" ]]
  grep -Fq "$3" "$GITHUB_STEP_SUMMARY"
  if grep -Eq 'fixture-(leak|key|host)' "$dir/log" "$GITHUB_STEP_SUMMARY"; then exit 1; fi
}
run_case 0 sftp,ssh 'smoke passed'
SILENT=1 run_case 1 sftp,ssh 'completion unconfirmed'
SSH_KEY='' run_case 1 '' 'configuration missing'
ACCOUNT=root run_case 1 '' 'configuration missing'
HOST_KEYS='x;x ssh-ed25519 fixture-host' run_case 1 '' 'configuration missing'
PIN_MATCH=false run_case 1 '' 'host pin mismatch'
HOST_KEYS='' run_case 1 '' 'host pin mismatch'
DIGEST=$(printf '0%.0s' {1..64}) run_case 1 '' 'checksum changed'
SFTP_RC=1 run_case 1 sftp 'SSH/SFTP upload failed'
SSH_RC=124 run_case 1 sftp,ssh 'timed out'
SSH_RC=255 run_case 1 sftp,ssh 'SSH interrupted'
for pair in 'Missing root approval|Approval unavailable' 'Deployment or backup in progress|lock busy' \
  'Schema change|Migration blocked' 'Different or incomplete release|digest conflicts' \
  'WOLFARI_FAIL HTTPS|Public HTTPS' 'WOLFARI_FAIL READINESS|Readiness failed' 'WOLFARI_FAIL SERVICE|Service failed' \
  'Smoke failed|Smoke or rollback failed' 'opaque|Installer failed'; do
  MESSAGE=${pair%|*} SSH_RC=1 run_case 1 sftp,ssh "${pair#*|}"
done
echo 'PASS: 20 offline upload/installer cases'
