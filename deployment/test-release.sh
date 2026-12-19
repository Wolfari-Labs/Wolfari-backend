#!/usr/bin/env bash
# Offline functional rehearsal, run as an unprivileged user. All operating-system,
# application and network calls are replaced below before invoking any function.
set -euo pipefail
source "$(dirname -- "$0")/install-release.sh"
(
  uname() { if [[ $1 == -s ]]; then echo Linux; else echo "$cpu"; fi; }
  node() { echo "$runtime"; }
  cpu=x86_64 runtime=linux/x64/24
  check_host linux/amd64
  if check_host linux/arm64; then exit 1; fi
  runtime=linux/arm64/24
  if check_host linux/amd64; then exit 1; fi
  cpu=aarch64
  check_host linux/arm64
  if check_host linux/amd64; then exit 1; fi
  cpu=x86_64 runtime=linux/x64/22
  if check_host linux/amd64; then exit 1; fi
)
base=$(mktemp -d)
trap 'rm -rf -- "$base"' EXIT
origin=https://release-test.invalid
old="$base/old"
candidate="$base/new"
for path in "$old" "$candidate"; do
  mkdir -p "$path/Wolfari-backend" "$path/Wolfari-web-new/dist/assets"
  echo '<script src="/assets/test-abc.js"></script>' > "$path/Wolfari-web-new/dist/index.html"
  echo 'ok' > "$path/Wolfari-web-new/dist/assets/test-abc.js"
done
# No root operations, host service, actual binary or provider is touched.
systemctl() { echo "$*" >> "$base/operations"; }
node() {
  [[ "$*" != "$fail_node" ]] || return 1
  case "$*" in
    'scripts/trial.mjs health') echo 'PASS app health; still verify SMTP delivery, storage permissions and public HTTPS' ;;
    'scripts/production-readiness.mjs') echo 'PASS local VPS release checks. Verify public HTTPS and enabled providers separately.' ;;
  esac
}
timeout() { shift; "$@"; }
curl() {
  case "${!#}" in
    "$origin/api/v1/auth/csrf") echo "$api_status" ;;
    "$origin/assets/test-abc.js") echo ok ;;
    "$origin/"|"$origin/app") echo '<script src="/assets/test-abc.js"></script>' ;;
    *) return 1 ;;
  esac
}
fail_node=none
api_status='401 application/json; charset=utf-8'
smoke_once "$old"
serve_release "$old" "$old" no
[[ ! -e "$base/operations" && ! -L "$base/current" ]]
if (node() { return 0; }; smoke_once "$old"); then exit 1; fi
api_status='200 text/html'
if smoke_once "$old"; then exit 1; fi
api_status='401 application/json'
fail_node=scripts/production-readiness.mjs
if smoke_once "$candidate"; then exit 1; fi
fail_node=none
switch_release "$old"
activate_release "$candidate" "$old" no
[[ $(readlink "$base/current") == "$candidate" ]]
switch_release "$old"
smoke() { [[ "$1" == "$old" ]]; }
if activate_release "$candidate" "$old" no; then exit 1; fi
[[ $(readlink "$base/current") == "$old" ]]
if activate_release "$candidate" "$old" yes; then exit 1; fi
[[ $(readlink "$base/current") == "$candidate" ]]
[[ $(tail -1 "$base/operations") == 'stop wolfari.target' ]]
fail_node='scripts/trial.mjs migrate'
switch_release "$old"
if activate_release "$candidate" "$old" yes; then exit 1; fi
[[ $(readlink "$base/current") == "$old" ]]
[[ $(tail -1 "$base/operations") == 'stop wolfari.target' ]]
# Exercise the real main control flow against a disposable filesystem. No sudo or host calls.
(
  script=$(dirname -- "$0")/install-release.sh
  sed -e 's/^  \[\[ \$EUID == 0 /  [[ 1 == 1 /' \
      -e "s|/srv/wolfari|$base|g; s|/etc/wolfari-release|$base/control|g; s|/run/lock/wolfari-release.lock|$base/lock|g" \
      -e 's|for dir in /srv |for dir in |' "$script" > "$base/isolated.sh"
  source "$base/isolated.sh"
  mkdir -p "$base"/{bin,releases,shared,incoming,control/approved,control/migrations}
  check_host() { return 0; }
  trusted_path() { return 0; }
  install() { echo unexpected >> "$base/install"; return 1; }
  approved() { [[ -e "$1" ]]; }
  digest=$(printf 'a%.0s' {1..64})
  commit=$(printf 'b%.0s' {1..40})
  marker=$base/control/approved/$digest
  attempt_install() { main "$base/incoming/release.tar.gz" "$digest" "$commit" "$commit"; }
  flock() { return 1; }
  touch "$marker"
  if attempt_install; then exit 1; else [[ $? == 3 ]]; fi
  # Simulate revocation between process start and lock acquisition.
  flock() { rm -f -- "$marker"; }
  if attempt_install; then exit 1; else [[ $? == 3 ]]; fi
  [[ ! -e "$base/install" && ! -e "$marker" ]]
)
echo 'PASS offline smoke contract, activation, rollback and schema-change stop.'
