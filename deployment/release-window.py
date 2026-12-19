"""Send from a reviewed checkout over the administrator channel only. No deploy-user entrypoint."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

BASE = Path('/srv/wolfari')
CONTROL = Path('/etc/wolfari-release')
LOCK = Path('/run/lock/wolfari-release.lock')
OWNER = 'user.wolfari.session'


def require(condition, code):
    if not condition:
        raise ValueError(code)


def trusted(path, folder=False):
    st = path.lstat()
    require((stat.S_ISDIR if folder else stat.S_ISREG)(st.st_mode)
            and st.st_uid == 0 and not st.st_mode & 0o6022, 'UNTRUSTED_PATH')
    return st


def version(path):
    trusted(path, True)
    trusted(path / '.prepared')
    trusted(path / 'release-manifest.json')
    manifest = json.loads((path / 'release-manifest.json').read_bytes())
    repos = manifest['repositories']
    be, web = repos['Wolfari-backend'], repos['Wolfari-web-new']
    digest = (path / '.prepared').read_text().strip()
    require(all(re.fullmatch('[a-f0-9]{40}', value) for value in (be, web)) and
            path.name == be[:12] + '-' + web[:12] and re.fullmatch('[a-f0-9]{64}', digest)
            and manifest['kind'] == 'paired-prebuilt-v2' and manifest['platform'] == 'linux/amd64',
            'INVALID_CURRENT')
    schema = sorted([p, h] for p, h in manifest['files'].items()
                    if re.fullmatch(r'Wolfari-backend/apps/[^/]+/migrations/V\d+\.sql', p))
    require(schema, 'MISSING_SCHEMA')
    return {'backend': be, 'web': web, 'digest': digest,
            'schema': hashlib.sha256(json.dumps(schema, separators=(',', ':')).encode()).hexdigest()}


def marker(folder, operation, digest, session):
    require(re.fullmatch('[a-f0-9]{64}', digest) and re.fullmatch('[a-f0-9]{32}', session),
            'INVALID_OWNER')
    target = folder / digest
    if operation == 'close':
        if os.path.lexists(target):
            info = trusted(target)
            require(info.st_nlink == 1 and info.st_size == 0 and info.st_gid == 0
                    and stat.S_IMODE(info.st_mode) == 0o600 and
                    os.getxattr(target, OWNER, follow_symlinks=False) == session.encode(),
                    'NOT_OUR_APPROVAL')
            target.unlink()
        return
    require(not any(folder.iterdir()), 'EXISTING_APPROVAL')
    if operation == 'open':
        # Set ownership before making an empty 0600 file usable by the installer.
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o200)
        try:
            os.setxattr(fd, OWNER, session.encode(), os.XATTR_CREATE)
            os.fchmod(fd, 0o600)
        except Exception:
            if os.path.samestat(target.lstat(), os.fstat(fd)):
                target.unlink()
            raise
        finally:
            os.close(fd)


def check_schema(current):
    # Only call the installed root-owned tool. It rejects legacy and uses read-only transactions.
    result = subprocess.run(['/bin/bash', '-c',
                             'source /srv/wolfari/bin/install-release.sh; migration_state "$1"',
                             'preflight', str(current)], cwd=current / 'Wolfari-backend',
                            env={'PATH': '/usr/local/bin:/opt/node24/bin:/usr/bin:/bin',
                                 'WOLFARI_CONFIG_DIR': '/etc/wolfari'},
                            capture_output=True, timeout=60)
    require(result.returncode == 0 and result.stdout.strip() == b'no', 'SCHEMA_OR_CONFIG_BLOCKED')


def main(operation, be, web, digest, schema, session, expected, installer):
    require(os.geteuid() == 0 and operation in ('plan', 'open', 'close')
            and all(re.fullmatch('[a-f0-9]{40}', s) for s in (be, web)), 'INVALID_REQUEST')
    for path in [Path('/etc'), CONTROL, CONTROL / 'approved', CONTROL / 'migrations',
                 Path('/srv'), BASE, BASE / 'bin', BASE / 'releases']:
        trusted(path, True)
    instance = json.loads(Path('/etc/wolfari/trial-instance.json').read_bytes())
    require((instance['profile'], instance['project'], instance['origin']) ==
            ('single-host-production', 'wolfari-production', 'https://wolfari.thepiece.io.vn'),
            'WRONG_INSTANCE')
    # A reboot can remove the lock file. Read-only planning never creates one.
    if operation != 'plan' or os.path.lexists(LOCK):
        fd = os.open(LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK |
                     (0 if operation == 'plan' else os.O_CREAT), 0o644)
        info = trusted(LOCK)
        require(info.st_nlink == 1 and os.path.samestat(info, os.fstat(fd)), 'UNSAFE_LOCK')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if operation == 'close':
        marker(CONTROL / 'approved', operation, digest, session)
        return {'closed': True}
    require(not any((CONTROL / 'migrations').iterdir()), 'MIGRATION_APPROVAL_PRESENT')
    link = BASE / 'current'
    current = link.resolve(strict=True)
    require(link.is_symlink() and current.parent == BASE / 'releases', 'INVALID_CURRENT')
    active = version(current)
    require(operation == 'plan' or active['digest'] == expected, 'CURRENT_CHANGED')
    candidate = BASE / 'releases' / (be[:12] + '-' + web[:12])
    if os.path.lexists(candidate):
        require(version(candidate) == dict(backend=be, web=web, digest=digest, schema=schema),
                'PREPARED_DIGEST_CONFLICT')
    require(active['schema'] == schema, 'SCHEMA_CHANGED')
    trusted(BASE / 'bin/install-release.sh')
    if operation == 'open':
        require(hashlib.sha256((BASE / 'bin/install-release.sh').read_bytes()).hexdigest() == installer,
                'REVIEWED_INSTALLER_REQUIRED')
    trusted(current / 'Wolfari-backend', True)
    check_schema(current)
    marker(CONTROL / 'approved', operation, digest, session)
    return active


if __name__ == '__main__':
    try:
        print(json.dumps(main(*sys.argv[1:])))
    except BlockingIOError:
        print('RELEASE_LOCK_BUSY')
        sys.exit(1)
    except Exception as error:
        print(str(error) if isinstance(error, ValueError) and
              re.fullmatch('[A-Z_]{3,48}', str(error)) else 'HOST_CHECK_FAILED')
        sys.exit(1)
