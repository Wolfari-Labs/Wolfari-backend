#!/usr/bin/env bash
# Root-owned entry point. Source this file in tests to exercise only the functions.
# Never install directly from a deploy-user-writable checkout.
set -euo pipefail

check_host() {
  local platform=$1 machine node_arch
  case "$platform" in
    linux/amd64) machine=x86_64; node_arch=x64 ;;
    linux/arm64) machine=aarch64; node_arch=arm64 ;;
    *) return 1 ;;
  esac
  [[ $(uname -s) == Linux && $(uname -m) == "$machine" &&
     $(node -p 'process.platform + "/" + process.arch + "/" + process.versions.node.split(".")[0]') == "linux/$node_arch/24" ]]
}

trusted_path() {
  local path=$1 mode
  [[ ! -L "$path" && $(stat -c %u -- "$path") == 0 ]] || return 1
  mode=$(stat -c %a -- "$path") || return 1
  (( (8#$mode & 0022) == 0 ))
}

approved() {
  [[ -f "$1" && ! -L "$1" && ! -s "$1" && $(stat -c '%u:%a:%h' "$1") == 0:600:1 ]]
}

switch_release() {
  local link="$base/.next.$$"
  ln -s -- "$1" "$link" && mv -Tf -- "$link" "$base/current"
}

smoke_once() {
  local release=$1
  (cd "$release/Wolfari-backend" && node scripts/trial.mjs health) |
    grep -F 'PASS app health;' >/dev/null || { echo 'WOLFARI_FAIL SERVICE' >&2; return 1; }
  (cd "$release/Wolfari-backend" && timeout 120 node scripts/production-readiness.mjs) |
    grep -Fx 'PASS local VPS release checks. Verify public HTTPS and enabled providers separately.' >/dev/null ||
    { echo 'WOLFARI_FAIL READINESS' >&2; return 1; }
  public_smoke "$release" || { echo 'WOLFARI_FAIL HTTPS' >&2; return 1; }
}

public_smoke() {
  local release=$1 entry code
  entry=$(grep -oE 'src="/assets/[A-Za-z0-9_.-]+\.js"' "$release/Wolfari-web-new/dist/index.html" | head -1) || return 1
  [[ -n "$entry" ]] || return 1
  for path in / /app; do
    curl -fsS --max-time 10 "$origin$path" | grep -F "$entry" >/dev/null || return 1
  done
  entry=${entry#src=\"}
  entry=${entry%\"}
  curl -fsS --max-time 15 "$origin$entry" | cmp -s - "$release/Wolfari-web-new/dist$entry" || return 1
  code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code} %{content_type}' "$origin/api/v1/auth/csrf") || return 1
  [[ "$code" == "401 application/json"* ]]
}

smoke() {
  local attempt
  for attempt in {1..12}; do
    if smoke_once "$1"; then return 0; fi
    sleep 5
  done
  return 1
}

activate_release() {
  local candidate=$1 old=$2 changed=$3
  systemctl stop wolfari.target || return 1
  if [[ "$changed" == yes ]]; then
    # A partially successful migration must not restart an incompatible binary.
    (cd "$candidate/Wolfari-backend" && node scripts/trial.mjs migrate) || {
      echo 'Migration failed. Writers remain stopped. Review the maintenance backup.' >&2
      return 1
    }
  fi
  if switch_release "$candidate" && systemctl start wolfari.target && smoke "$candidate"; then
    echo "Activated $candidate"
    return 0
  fi
  systemctl stop wolfari.target || return 1
  if [[ -n "$old" && "$changed" == no ]]; then
    echo 'Smoke failed. Restoring the previous compatible release.' >&2
    if switch_release "$old" && systemctl start wolfari.target && smoke "$old"; then
      echo 'Previous release is healthy. Deployment failed.' >&2
    else
      systemctl stop wolfari.target || true
      echo 'Rollback failed. Keep traffic closed and inspect the service journal.' >&2
    fi
  else
    echo 'No compatible fallback. Writers stopped. Manual recovery required.' >&2
  fi
  return 1
}

# No automatic migration on schema drift. Compare the live history as well as
# the previous release, in case an operator migrated the database separately.
migration_state() {
  node --input-type=module - "$1" <<'NODE'
import { readFile } from 'node:fs/promises';
import { services, appNames } from './scripts/config.mjs';
import { checkMarker, configDirectory, checkTrial } from './scripts/trial.mjs';
import { databaseTargets, doctor } from './scripts/migrations.mjs';
try {
  const dir = configDirectory();
  const instance = await checkMarker(dir);
  if (instance.project !== 'wolfari-production' || instance.origin !== 'https://wolfari.thepiece.io.vn')
    throw Error();
  const configs = await checkTrial(dir);
  const targets = await databaseTargets(services, service => configs.get(appNames[service]).DATABASE_URL);
  const reports = await Promise.all(targets.map(doctor));
  if (reports.some(r => r.legacy)) throw Error();
  const old = process.argv[2];
  async function schema(path) {
    const { files } = JSON.parse(await readFile(path + '/release-manifest.json', 'utf8'));
    return JSON.stringify(Object.entries(files).filter(([p]) =>
      /^Wolfari-backend\/apps\/[^/]+\/migrations\/V\d+\.sql$/.test(p)).sort());
  }
  const different = old && await schema(old) !== await schema('..');
  console.log(different || reports.some(r => r.pending.length) ? 'yes' : 'no');
} catch {
  console.error('Check configuration, database availability and migration history locally.');
  process.exitCode = 1;
}
NODE
}

serve_release() {
  local release=$1 old=$2 state=$3
  if [[ "$old" == "$release" && "$state" == no ]]; then
    smoke "$release" || return 1
  else
    activate_release "$release" "$old" "$state" || return 1
  fi
}

main() {
  [[ $EUID == 0 && ($# == 4 || ($# == 5 && $5 == --prepare)) ]] || {
    echo 'Usage: sudo install-release.sh /srv/wolfari/incoming/FILE.tar.gz sha256 backend_sha web_sha [--prepare]' >&2
    return 2
  }
  export PATH=/usr/local/bin:/opt/node24/bin:/usr/bin:/bin WOLFARI_CONFIG_DIR=/etc/wolfari
  unset NODE_OPTIONS NODE_PATH
  umask 022
  local base=/srv/wolfari origin=https://wolfari.thepiece.io.vn platform=linux/amd64
  local archive=$1 sha=$2 be=$3 web=$4 old='' stage release state file dst
  [[ "$archive" =~ ^/srv/wolfari/incoming/[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.tar\.gz$ &&
     "$sha" =~ ^[0-9a-f]{64}$ && "$be" =~ ^[0-9a-f]{40}$ && "$web" =~ ^[0-9a-f]{40}$ ]] || return 2
  check_host "$platform" || { echo "Expected $platform with native Node 24." >&2; return 2; }
  for dir in /srv "$base" "$base/bin" "$base/releases" "$base/shared" /etc/wolfari-release \
             /etc/wolfari-release/{approved,migrations}; do
    [[ -d "$dir" ]] && trusted_path "$dir" || return 3
  done
  [[ -d "$base/incoming" && ! -L "$base/incoming" && ! -L "$base/shared/assets" ]] || return 3
  if [[ -e "$base/shared/assets" ]]; then
    [[ -d "$base/shared/assets" ]] && trusted_path "$base/shared/assets" || return 3
  fi
  trusted_path "$base/bin/install-release.sh" && trusted_path "$base/bin/verify-release.py" || return 3
  exec 9>/run/lock/wolfari-release.lock
  flock -n 9 || { echo 'Deployment or backup in progress.' >&2; return 3; }
  # Reconcile revocation and installation under the same lock.
  approved "/etc/wolfari-release/approved/$sha" || { echo 'Missing root approval for this exact archive.' >&2; return 3; }
  install -d -o root -g root -m 0755 "$base/releases" "$base/shared/assets"
  release="$base/releases/${be:0:12}-${web:0:12}"
  [[ ! -L "$release" ]] || return 3
  stage=$release
  if [[ ! -e "$release" ]]; then
    stage=$(mktemp -d "$base/releases/.prepare.XXXXXXXX")/release
  fi
  python3 -I "$base/bin/verify-release.py" "$archive" "$sha" "$be" "$web" "$stage" "$platform"
  if [[ "$stage" != "$release" ]]; then
    # Runtime operator scripts depend on pg and DuckDB from the root devDependencies.
    # Only install pinned packages. Never run build or package lifecycle scripts here.
    (cd "$stage/Wolfari-backend" && [[ $(corepack pnpm --version) == 10.34.5 ]] &&
       corepack pnpm install --frozen-lockfile --ignore-scripts --prod=false &&
       node scripts/check-release-native.mjs "$platform") || {
      echo 'Dependency installation or runtime import failed.' >&2
      return 4
    }
    printf '%s\n' "$sha" > "$stage/.prepared"
    mv -T "$stage" "$release"
    rmdir "$(dirname "$stage")"
  else
    (cd "$release/Wolfari-backend" && node scripts/check-release-native.mjs "$platform") || return 4
  fi
  if [[ ${5:-} == --prepare ]]; then echo "Prepared $release"; return 0; fi
  if [[ -L "$base/current" ]]; then
    old=$(readlink -e "$base/current")
    [[ "$old" =~ ^/srv/wolfari/releases/[0-9a-f]{12}-[0-9a-f]{12}$ && -f "$old/.prepared" ]] || return 3
    trusted_path "$old" && trusted_path "$old/.prepared" && trusted_path "$old/release-manifest.json" || return 3
  elif [[ -e "$base/current" ]]; then
    return 3
  fi
  cd "$release/Wolfari-backend"
  node scripts/trial.mjs check | grep -F 'PASS single-host-production config,' >/dev/null ||
    { echo 'WOLFARI_FAIL CONFIG' >&2; return 4; }
  state=$(migration_state "$old")
  [[ "$state" == yes || "$state" == no ]] || return 3
  if [[ "$state" == yes ]]; then
    approved "/etc/wolfari-release/migrations/$sha" || {
      echo 'Schema change. Require a reviewed migration and verified recovery before root approval.' >&2
      return 3
    }
  fi
  # Content-addressed bundles remain available to old tabs and to rollback.
  local assets="$release/Wolfari-web-new/dist/assets"
  [[ -d "$assets" && ! -L "$assets" ]] || return 4
  # Never follow a link or publish into a writable subtree inherited from a prior install.
  local unsafe
  unsafe=$(find "$base/shared/assets" \( ! -uid 0 -o -perm /022 -o ! \( -type d -o -type f \) \) -print -quit) || return 4
  [[ -z "$unsafe" ]] || return 4
  while IFS= read -r -d '' file; do
    dst="$base/shared/assets/${file#"$assets/"}"
    if [[ -e "$dst" ]]; then
      cmp -s "$file" "$dst" || { echo 'Conflicting immutable asset.' >&2; return 4; }
    else
      install -D -m 0644 -- "$file" "$dst.tmp.$$"
      mv -T -- "$dst.tmp.$$" "$dst"
    fi
  done < <(find "$assets" -type f -print0)
  serve_release "$release" "$old" "$state" || return 1
  printf 'WOLFARI_INSTALLED %s %s %s\n' "$sha" "$be" "$web"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
