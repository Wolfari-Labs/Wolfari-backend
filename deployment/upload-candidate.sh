#!/usr/bin/env bash
# Called only after a second trusted verifier pass in the production job.
set -euo pipefail
umask 077
fail() {
  printf '**%s**\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  exit 1
}
[[ ${DIGEST:-} =~ ^[a-f0-9]{64}$ && ${GITHUB_SHA:-} =~ ^[a-f0-9]{40}$ &&
   ${WEB_SHA:-} =~ ^[a-f0-9]{40}$ && -f ${ARCHIVE:-} && ! -L $ARCHIVE &&
   $ARCHIVE =~ ^/[a-zA-Z0-9/._-]+/release\.tar\.gz$ ]] ||
  fail 'Artifact invalid. Select a verified candidate.'
# Only the masked known_hosts secret supplies the address, after the runner
# compared its first field with the protected environment variable.
[[ ${PIN_MATCH:-} == true && ${HOST_KEYS:-} == *' '* ]] ||
  fail 'SSH host pin mismatch. Verify the first known_hosts entry independently.'
TARGET=${HOST_KEYS%% *}
[[ ${ACCOUNT:-} =~ ^[a-z_][a-z0-9_-]*$ && $ACCOUNT != root &&
   ${TARGET:-} =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ && -n ${SSH_KEY:-} && -n ${HOST_KEYS:-} ]] ||
  fail 'SSH configuration missing or invalid. Check production secrets and restricted account.'

keys=$(mktemp -d)
trap 'rm -f -- "$keys/key" "$keys/hosts" "$keys/status"; rmdir -- "$keys"' EXIT
printf '%s\n' "$SSH_KEY" > "$keys/key"
printf '%s\n' "$HOST_KEYS" > "$keys/hosts"
unset SSH_KEY HOST_KEYS
opts=(-F /dev/null -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15
      -o ServerAliveCountMax=3 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes
      -o GlobalKnownHostsFile=/dev/null -o UserKnownHostsFile="$keys/hosts" -i "$keys/key")
remote="/srv/wolfari/incoming/$DIGEST.tar.gz"
[[ $(sha256sum -- "$ARCHIVE" | cut -d' ' -f1) == "$DIGEST" ]] ||
  fail 'Artifact checksum changed. Do not install.'
# No -p: the restricted server does not allow fsetstat. Never suppress batch failures.
printf 'put %s %s\n' "$ARCHIVE" "$remote" |
  timeout -k 10 240 sftp -b - "${opts[@]}" "$ACCOUNT@$TARGET" >"$keys/status" 2>&1 ||
  fail 'SSH/SFTP upload failed. Verify host keys, permissions, connection and timeout.'
rc=0
timeout -k 10 900 ssh "${opts[@]}" "$ACCOUNT@$TARGET" \
  "sudo -n /srv/wolfari/bin/install-release.sh $remote $DIGEST $GITHUB_SHA $WEB_SHA" >"$keys/status" 2>&1 || rc=$?
if (( rc != 0 )); then
  case "$rc" in
    124|137|255) fail 'SSH interrupted or timed out. Confirm installer lock and active release before retry.' ;;
  esac
  # Never forward remote output, paths, command lines or logs into Actions.
  if grep -Eqi 'Missing root approval|approval (expired|missing)' "$keys/status"; then
    fail 'Approval unavailable. Reconcile the local release session.'
  elif grep -Eqi 'Deployment or backup in progress|lock busy' "$keys/status"; then
    fail 'Installer lock busy. Check active release or backup.'
  elif grep -Eqi 'Schema change|migration|schema drift' "$keys/status"; then
    fail 'Migration blocked. Review schema and recovery separately.'
  elif grep -Eqi 'Different or incomplete release|prepared.*(different|mismatch)|conflicting.*digest' "$keys/status"; then
    fail 'Installer digest conflicts with the prepared release. Inspect the existing pair.'
  elif grep -Fxq 'WOLFARI_FAIL CONFIG' "$keys/status"; then
    fail 'Configuration check failed. Inspect the selected release.'
  elif grep -Fxq 'WOLFARI_FAIL HTTPS' "$keys/status"; then
    fail 'Public HTTPS smoke failed. Check proxy, assets and rollback status.'
  elif grep -Fxq 'WOLFARI_FAIL READINESS' "$keys/status"; then
    fail 'Readiness failed. Inspect the protected service journal and rollback status.'
  elif grep -Fxq 'WOLFARI_FAIL SERVICE' "$keys/status"; then
    fail 'Service failed. Check unit status and rollback.'
  elif grep -Eqi 'Smoke failed|Rollback failed|Writers stopped' "$keys/status"; then
    fail 'Smoke or rollback failed. Check active release and service state.'
  else
    fail 'Installer failed. Inspect the protected journal before retry.'
  fi
fi
[[ $(tail -n 1 "$keys/status") == "WOLFARI_INSTALLED $DIGEST $GITHUB_SHA $WEB_SHA" ]] ||
  fail 'Installer completion unconfirmed. Inspect current and service state. Do not retry.'
printf 'Installer verification and smoke passed.\n' >> "$GITHUB_STEP_SUMMARY"
