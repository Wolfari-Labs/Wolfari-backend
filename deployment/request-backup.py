"""Pinned operator entrypoint. Request only the reviewed, pre-provisioned systemd unit."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

UNIT = 'wolfari-backup.service'
SERVICE_SHA = '9ab43554e086901e048d6363b11714df7261d66bfdfa5f570860071ce586bf7f'
SCRIPT_SHA = '0fb0a35730ad3a48bed10d33abd073b8ac3dbc355bafd3491d8214a02682e753'


def require(test):
    if not test:
        raise ValueError('Refused')


def trusted(path, digest):
    for parent in path.parents:
        meta = parent.lstat()
        require(stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0 and not meta.st_mode & 0o022)
    meta = path.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_uid == 0 and meta.st_nlink == 1
            and not meta.st_mode & 0o022 and meta.st_size <= 65536)
    require(hashlib.sha256(path.read_bytes()).hexdigest() == digest)


def call(*args):
    return subprocess.run(args, capture_output=True, text=True, check=True, timeout=8,
                          env={'PATH': '/usr/local/bin:/opt/node24/bin:/usr/bin:/bin'}).stdout.strip()


def validate_setup(active, expected):
    # Recheck metadata at dispatch, without exposing host config over SSH.
    import fcntl
    link = Path('/srv/wolfari/current').lstat()
    require(stat.S_ISLNK(link.st_mode) and link.st_uid == 0)
    receipt = active / '.prepared'
    meta = receipt.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_uid == 0
            and not meta.st_mode & 0o022 and meta.st_size <= 65 and receipt.read_text().strip() == expected)
    directory = Path('/var/backups/wolfari')
    env = Path('/etc/wolfari-backup.env')
    for path in [directory, env]:
        for parent in path.parents:
            st = parent.lstat()
            require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022)
    st = directory.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == st.st_gid == 0
            and stat.S_IMODE(st.st_mode) == 0o700 and not any(directory.glob('*.age.partial')))
    st = env.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == st.st_gid == 0 and st.st_nlink == 1
            and stat.S_IMODE(st.st_mode) == 0o600 and st.st_size <= 4096)
    # Only one plain public recipient is permitted. Validate it before any service stop.
    lines = [x.strip() for x in env.read_text().splitlines() if x.strip() and not x.strip().startswith('#')]
    require(len(lines) == 1 and re.fullmatch(r'AGE_RECIPIENT=age1[023456789acdefghjklmnpqrstuvwxyz]{58}', lines[0]))
    subprocess.run(['/usr/bin/age', '-r', lines[0].split('=', 1)[1]], input=b'',
                   capture_output=True, check=True, timeout=5, env={'PATH': '/usr/bin:/bin'})
    try:
        fd = os.open('/run/lock/wolfari-release.lock', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return  # The service creates the lock after a reboot.
    try:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == 0)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    finally:
        os.close(fd)


def request(expected):
    require(os.geteuid() == 0 and re.fullmatch('[a-f0-9]{64}', expected))
    root = Path('/srv/wolfari')
    active = (root / 'current').resolve(strict=True)
    require(active.parent == root / 'releases' and (active / '.prepared').read_text().strip() == expected)
    marker = json.loads(Path('/etc/wolfari/trial-instance.json').read_text())
    require(marker['project'] == 'wolfari-production' and marker['profile'] == 'single-host-production'
            and marker['origin'] == 'https://wolfari.thepiece.io.vn')
    for name in ['approved', 'migrations']:
        require(not any(Path('/etc/wolfari-release', name).iterdir()))
    unit = Path('/etc/systemd/system') / UNIT
    trusted(unit, SERVICE_SHA)
    trusted(active / 'Wolfari-backend/deployment/backup.sh', SCRIPT_SHA)
    data = dict(line.split('=', 1) for line in call('/usr/bin/systemctl', 'show', UNIT,
                '--property=FragmentPath,DropInPaths,ActiveState,NeedDaemonReload').splitlines())
    require(data == {'FragmentPath': str(unit), 'DropInPaths': '', 'ActiveState': 'inactive',
                     'NeedDaemonReload': 'no'})
    require(call('/usr/bin/systemctl', 'is-active', 'wolfari.target') == 'active')
    validate_setup(active, expected)
    require((root / 'current').resolve(strict=True) == active)
    # The unit itself serializes with deployment via the release lock. No retry on timeout.
    call('/usr/bin/systemctl', 'start', '--no-block', UNIT)
    return 'QUEUED'


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2)
        print(request(sys.argv[1]))
    except Exception:
        print('UNCONFIRMED')
        sys.exit(1)
