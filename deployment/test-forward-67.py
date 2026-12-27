#!/usr/bin/env python3
"""Rehearse Identity V003 -> V004 with rotated sessions in disposable offline PostgreSQL."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import hashlib
import json
import secrets
import time

spec = spec_from_file_location('forward65', Path(__file__).with_name('test-forward-65.py'))
base = module_from_spec(spec)
spec.loader.exec_module(base)
window, docker, require = base.window, base.docker, base.require
FOLDER = base.ROOT / 'apps/identity-service/migrations'


def rehearse(cid):
    for _ in range(60):
        if not docker('exec', cid, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', check=False).returncode:
            break
        time.sleep(0.5)
    else:
        raise RuntimeError('PostgreSQL unavailable')
    docker('exec', '-i', cid, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
           data='CREATE USER identity_app; CREATE DATABASE identity_db OWNER identity_app;')

    def sql(text, expect_error=False):
        result = docker('exec', '-i', cid, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                        '-U', 'identity_app', '-d', 'identity_db', data=text, check=False)
        require((result.returncode != 0) == expect_error, result.stderr or 'Expected SQL rejection')
        return result.stderr if expect_error else result.stdout.strip()

    def preflight():
        return sql(window.forward_query('identity', window.FORWARD_67_CHECKS).decode())

    receipts = {}

    def program(version):
        raw = (FOLDER / (version + '.sql')).read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        prefix = f"SET wolfari.migration_receipts = '{json.dumps(receipts)}';\n" if version == 'V003' else ''
        prefix += f"SET wolfari.migration_sha256 = '{sha}';\n" if version >= 'V003' else ''
        receipts[version] = {'sha256': sha, 'source': 'executed'}
        return prefix + raw.decode()

    for version in ('V001', 'V002', 'V003'):
        sql(program(version))
    sql("""INSERT INTO users(email,full_name) VALUES('lab@example.test','Local test');
        INSERT INTO refresh_sessions(user_id,family_id,token_hash,expires_at)
          SELECT id,gen_random_uuid(),'new',now()+interval '1 day' FROM users;
        INSERT INTO refresh_sessions(user_id,family_id,token_hash,expires_at,replaced_by_session_id)
          SELECT user_id,family_id,'old',expires_at,id FROM refresh_sessions;""")
    rows = "SELECT to_jsonb(s)-'device_label' FROM refresh_sessions s ORDER BY id"
    before = sql(rows)
    require(preflight() == 't', 'Preflight failed')
    forward = program('V004')
    require('division by zero' in sql(forward.replace('COMMIT;', 'SELECT 1/0; COMMIT;'), True), 'Failure missing')
    require(sql('SELECT count(*) FROM schema_migrations;') == '3' and preflight() == 't', 'Partial migration')
    sql(forward)
    require(preflight() == 'f', 'Stale preflight accepted')
    require(sql(rows) == before and sql('SELECT count(device_label) FROM refresh_sessions') == '0',
            'Existing sessions changed')
    require(sql("SELECT version||':'||sha256 FROM schema_migrations ORDER BY version;").splitlines()
            == [f"{v}:{r['sha256']}" for v, r in receipts.items()], 'Checksums')
    sql("UPDATE refresh_sessions SET device_label='Android' WHERE token_hash='new';")
    sql("UPDATE refresh_sessions SET device_label=repeat('x',81);", True)
    print('PASS 66 -> 67, transactional failure, rotated sessions preserved, checksums and length')


if __name__ == '__main__':
    container = docker('run', '--pull=never', '--rm', '-d', '--network', 'none',
                       '--name', 'wolfari-forward-lab-' + secrets.token_hex(8),
                       '--tmpfs', '/var/lib/postgresql/data:rw,size=512m', '-e',
                       'POSTGRES_HOST_AUTH_METHOD=trust', base.IMAGE).stdout.strip()
    try:
        rehearse(container)
    finally:
        docker('rm', '-f', container)
