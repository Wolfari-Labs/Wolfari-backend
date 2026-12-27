"""Send from a reviewed checkout over the administrator channel only. No deploy-user entrypoint."""
import base64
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
# SHA-256 of the complete sorted migration inventories, not just Trip's last file.
V025 = '65a94080c16d0a22dd204e7c89f180bdbc7222acf890841cc4c59953dab1f33c'
V026 = 'ff35398a866634a14c194ba076a84840f47fb8a75a386c3c4d5d41b47d93c23d'
SCHEMA_65 = 'd129d382fafc4d5ca44f180ee44a4437b9732fc4a5261564aa16c20c9b525f59'
SCHEMA_66 = '626291732e56cecb38adcf01b0f34aee2ecb234087e2e0a6e29f17313643f4e9'
SCHEMA_67 = 'ea5bc03d23dd01449e6223e956bbe2ad3c84079829bc5b4a7116617075b01074'
# Installed DSS pair ca14d48 / a66dcf1. Promotion 52159897567, 28 Dec 2026.
# Require the reviewed tar digest even if another release has the same schema.
RELEASE_66 = '7a5ad2c808d52b4ce3705e35bd9b37cdbb16d10d5b80667ff0c4d1a30b57d19b'
RELEASE_59 = '87e0637061997ae966b919f104a4559a7600889a8b60c9be0bc940e245134598'
# The paired release of 24/12/2026. If another release without migrations has been installed since,
# review and pin the digest that is running before preparing the 65 -> 66 upgrade.
RELEASE_65 = '5ef8dd0a33a6b384b1548e936ca04e6a85fa15246a58a94cc1d1487a6bee75c8'
V025_RELEASE = '6ff044d310e539c0bf18850ef18af38689f30d7fdc9a2cbefe715e57d92ffb1b'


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


def migration_plan(active, schema):
    if active['schema'] == schema:
        return None
    if (active['schema'], schema, active['digest']) == (V026, SCHEMA_65, RELEASE_59):
        return 'FORWARD_65'
    if (active['schema'], schema, active['digest']) == (SCHEMA_65, SCHEMA_66, RELEASE_65):
        return 'FORWARD_66'
    if (active['schema'], schema) == (SCHEMA_66, SCHEMA_67):
        require(isinstance(RELEASE_66, str) and re.fullmatch('[a-f0-9]{64}', RELEASE_66)
                and active['digest'] == RELEASE_66, 'SCHEMA_CHANGED')
        return 'FORWARD_67'
    # This exception is one-way and restricted to the reviewed, running release.
    require((active['schema'], schema, active['digest']) == (V025, V026, V025_RELEASE),
            'SCHEMA_CHANGED')
    return 'TRIP_V026'


def check_trip_v025():
    # Check the live table as well as the recorded history. Never execute candidate SQL here.
    sql = b"""
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '3s';
SELECT current_database() = 'trip_db' AND current_user = 'trip_app'
    AND (SELECT count(*) = 25 AND max(version) = 'V025' FROM public.schema_migrations)
    AND (SELECT relowner = current_user::regrole AND relkind = 'r'
         FROM pg_class WHERE oid = 'public.selected_locations'::regclass)
    AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.selected_locations'::regclass
                    AND attname = 'position' AND NOT attisdropped)
    AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.selected_locations'::regclass
                    AND conname IN ('ck_selected_locations_position','uq_selected_locations_position'))
    AND to_regclass('public.uq_selected_locations_position') IS NULL;
ROLLBACK;
"""
    result = subprocess.run(['/usr/bin/docker', 'exec', '-i', 'wolfari-production-postgres-1',
                             'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'trip_app',
                             '-d', 'trip_db'], input=sql, capture_output=True, timeout=10,
                            env={'PATH': '/usr/bin:/bin'})
    require(result.returncode == 0 and result.stdout.strip() == b't', 'TRIP_SCHEMA_DRIFT')


# check_schema verifies every applied checksum first. Check target object collisions
# and the Finance key that the forward migration replaces, using the service owners.
FORWARD_CHECKS = {
    'trip': (26, """to_regclass('public.trip_destination_drafts') IS NULL
        AND to_regclass('public.trip_members') IS NOT NULL"""),
    'travel': (10, """to_regclass('public.provider_configs') IS NOT NULL
        AND NOT EXISTS (SELECT FROM unnest(ARRAY['poi_curation_releases','poi_entities',
          'poi_entity_members','poi_curation','poi_hours','admin_audit_logs']) AS t(name)
          WHERE to_regclass('public.' || name) IS NOT NULL)"""),
    'automation': (11, """to_regclass('public.provider_configs') IS NULL
        AND to_regclass('public.admin_audit_logs') IS NULL"""),
    'finance': (9, """EXISTS (SELECT FROM pg_constraint
        WHERE conrelid='public.contributions'::regclass AND conname='uq_contributions_2'
          AND contype='u' AND convalidated
          AND pg_get_constraintdef(oid)='UNIQUE (request_id, member_user_id)')
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE NOT attisdropped AND
          ((attrelid='public.contributions'::regclass AND attname='replaces_contribution_id')
          OR (attrelid='public.fund_expenses'::regclass AND attname='advanced_by_user_id')))"""),
}


FORWARD_66_CHECKS = {
    'travel': (13, """to_regclass('public.poi_planning') IS NULL
        AND to_regclass('public.poi_curation_releases') IS NOT NULL
        AND EXISTS (SELECT FROM pg_constraint WHERE conrelid=to_regclass('public.poi_hours')
          AND conname='ck_poi_hours_source' AND contype='c' AND convalidated)
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.poi_curation_releases')
          AND attname IN ('approved_by','approved_on') AND NOT attisdropped)"""),
}


FORWARD_67_CHECKS = {
    'identity': (3, """EXISTS (SELECT FROM pg_class WHERE oid=to_regclass('public.refresh_sessions')
                       AND relkind='r' AND relowner=current_user::regrole)
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.refresh_sessions')
            AND attname='device_label' AND NOT attisdropped)
        AND (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.refresh_sessions')
            AND attname IN ('id','user_id','family_id') AND atttypid='uuid'::regtype
            AND attnotnull AND NOT attisdropped)=3"""),
}


def forward_query(service, checks=FORWARD_CHECKS):
    count, predicate = checks[service]
    return f"""BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '3s';
SELECT current_database() = '{service}_db' AND current_user = '{service}_app'
    AND (SELECT count(*) = {count} AND max(version) = 'V{count:03d}' FROM public.schema_migrations)
    AND ({predicate});
ROLLBACK;
""".encode()


def check_forward(checks=FORWARD_CHECKS):
    for service in checks:
        result = subprocess.run(['/usr/bin/docker', 'exec', '-i', 'wolfari-production-postgres-1',
                                 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', service + '_app',
                                 '-d', service + '_db'], input=forward_query(service, checks),
                                capture_output=True, timeout=10, env={'PATH': '/usr/bin:/bin'})
        require(result.returncode == 0 and result.stdout.strip() == b't', 'FORWARD_SCHEMA_DRIFT')


def approvals(operation, digest, session, migration=None):
    primary = CONTROL / 'approved'
    secondary = CONTROL / 'migrations'
    if operation == 'close':
        marker(primary, 'close', digest, session)
        marker(secondary, 'close', digest, session)
        return
    if operation in ('plan', 'audit'):
        marker(primary, operation, digest, session)
        return
    if not migration:
        require(operation == 'open', 'CURRENT_CHANGED')
        marker(primary, 'open', digest, session)
        return
    require((operation, migration) in (('open-v026', 'TRIP_V026'), ('open-65', 'FORWARD_65'),
                                      ('open-66', 'FORWARD_66'), ('open-67', 'FORWARD_67')),
            'MIGRATION_CONFIRMATION_REQUIRED')
    marker(secondary, 'open', digest, session)
    try:
        marker(primary, 'open', digest, session)
    except Exception:
        marker(secondary, 'close', digest, session)
        raise


def check_schema(current):
    # Only call the installed root-owned tool. It rejects legacy and uses read-only transactions.
    result = subprocess.run(['/bin/bash', '-c',
                             'source /srv/wolfari/bin/install-release.sh; migration_state "$1"',
                             'preflight', str(current)], cwd=current / 'Wolfari-backend',
                            env={'PATH': '/usr/local/bin:/opt/node24/bin:/usr/bin:/bin',
                                 'WOLFARI_CONFIG_DIR': '/etc/wolfari'},
                            capture_output=True, timeout=60)
    require(result.returncode == 0 and result.stdout.strip() == b'no', 'SCHEMA_OR_CONFIG_BLOCKED')


def check_configuration(current):
    """Run only the installed trusted validator and the reviewed, in-memory auditor."""
    env = {'PATH': '/usr/local/bin:/opt/node24/bin:/usr/bin:/bin',
           'WOLFARI_CONFIG_DIR': '/etc/wolfari'}
    scripts = current / 'Wolfari-backend/scripts'
    trusted(scripts, True)
    manifest = json.loads((current / 'release-manifest.json').read_bytes())
    for name in ('trial.mjs', 'config.mjs'):
        trusted(scripts / name)
        require(hashlib.sha256((scripts / name).read_bytes()).hexdigest() ==
                manifest['files']['Wolfari-backend/scripts/' + name], 'HOST_VALIDATOR_MISMATCH')
    source = base64.b64decode(globals().get('ENV_AUDIT_B64', ''), validate=True)
    require(source, 'MISSING_CONFIG_AUDIT')
    result = subprocess.run(['node', '--input-type=module', '-'], input=source,
                            cwd=current / 'Wolfari-backend', env=env, capture_output=True, timeout=25)
    require(result.returncode == 0 and result.stdout.strip(), 'CONFIG_AUDIT_UNAVAILABLE')
    report = json.loads(result.stdout)
    issues = report.get('issues')
    require(report.get('status') == 'OK' and isinstance(issues, list) and
            all(i.get('status') in ('deprecated', 'unknown') for i in issues), 'CONFIG_AUDIT_BLOCKED')
    # Only bounded labels are returned. Do not forward node stderr, values or arbitrary names.
    return {label: sum(i['status'] == label for i in issues) for label in ('deprecated', 'unknown')}


def check_services():
    cli = Path('/usr/local/sbin/wolfari-ops')
    for parent in (Path('/usr'), Path('/usr/local'), cli.parent):
        trusted(parent, True)
    trusted(cli)
    counts = {}
    for command, size in (('status', 13), ('health', 14)):
        result = subprocess.run([str(cli), command, '--json'], env={'PATH': '/usr/bin:/bin'},
                                timeout=15, capture_output=True)
        require(result.returncode == 0 and result.stdout.strip(), 'HOST_NOT_READY')
        report = json.loads(result.stdout)
        rows = report.get('results')
        require(report.get('ok') is True and isinstance(rows, list) and len(rows) == size and
                len({row.get('check') for row in rows if row.get('ok') is True and
                     row.get('check')}) == size, 'HOST_NOT_READY')
        counts[command] = size
    return counts


def main(operation, be, web, digest, schema, session, expected, installer):
    import fcntl
    require(os.geteuid() == 0 and operation in ('plan', 'open', 'open-v026', 'open-65', 'open-66', 'open-67',
                                                   'close', 'audit')
            and all(re.fullmatch('[a-f0-9]{40}', s) for s in (be, web)), 'INVALID_REQUEST')
    for path in [Path('/etc'), CONTROL, CONTROL / 'approved', CONTROL / 'migrations',
                 Path('/srv'), BASE, BASE / 'bin', BASE / 'releases']:
        trusted(path, True)
    instance = json.loads(Path('/etc/wolfari/trial-instance.json').read_bytes())
    require((instance['profile'], instance['project'], instance['origin']) ==
            ('single-host-production', 'wolfari-production', 'https://wolfari.thepiece.io.vn'),
            'WRONG_INSTANCE')
    # A reboot can remove the lock file. Read-only planning never creates one.
    if operation not in ('plan', 'audit') or os.path.lexists(LOCK):
        fd = os.open(LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK |
                     (0 if operation in ('plan', 'audit') else os.O_CREAT), 0o644)
        info = trusted(LOCK)
        require(info.st_nlink == 1 and os.path.samestat(info, os.fstat(fd)), 'UNSAFE_LOCK')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if operation == 'close':
        approvals(operation, digest, session)
        return {'closed': True}
    require(not any((CONTROL / 'migrations').iterdir()), 'MIGRATION_APPROVAL_PRESENT')
    link = BASE / 'current'
    current = link.resolve(strict=True)
    require(link.is_symlink() and current.parent == BASE / 'releases', 'INVALID_CURRENT')
    active = version(current)
    require(operation == 'plan' or active['digest'] == expected, 'CURRENT_CHANGED')
    if operation == 'audit':
        # Only an inspection of the active receipt. Cannot open a deployment window.
        require((be, web, digest) == (active['backend'], active['web'], active['digest']),
                'CURRENT_CHANGED')
        schema = active['schema']
    candidate = BASE / 'releases' / (be[:12] + '-' + web[:12])
    if os.path.lexists(candidate):
        require(version(candidate) == dict(backend=be, web=web, digest=digest, schema=schema),
                'PREPARED_DIGEST_CONFLICT')
    active['migration'] = migration_plan(active, schema)
    trusted(BASE / 'bin/install-release.sh')
    require(hashlib.sha256((BASE / 'bin/install-release.sh').read_bytes()).hexdigest() == installer,
            'REVIEWED_INSTALLER_REQUIRED')
    trusted(current / 'Wolfari-backend', True)
    active['config'] = check_configuration(current)
    check_schema(current)
    if active['migration'] == 'TRIP_V026':
        check_trip_v025()
    elif active['migration'] == 'FORWARD_65':
        require(active['config'] == {'unknown': 0, 'deprecated': 0}, 'CONFIG_AUDIT_BLOCKED')
        check_forward()
    elif active['migration'] == 'FORWARD_66':
        require(active['config'] == {'unknown': 0, 'deprecated': 0}, 'CONFIG_AUDIT_BLOCKED')
        check_forward(FORWARD_66_CHECKS)
    elif active['migration'] == 'FORWARD_67':
        require(active['config'] == {'unknown': 0, 'deprecated': 0}, 'CONFIG_AUDIT_BLOCKED')
        check_forward(FORWARD_67_CHECKS)
    active['services'] = check_services()
    approvals(operation, digest, session, active['migration'])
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
