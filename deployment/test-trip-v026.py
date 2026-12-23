#!/usr/bin/env python3
"""Opt-in local rehearsal. Only synthetic rows, no network, ports or host mounts."""
import hashlib
from pathlib import Path
import secrets
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'postgres:17.11-alpine3.24@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24'
TRIP = ROOT / 'apps/trip-workspace-service/migrations'


def docker(*args, data=None, check=True):
    return subprocess.run(['docker', *args], input=data, capture_output=True, check=check,
                          timeout=90, text=True, encoding="utf-8")


def rehearse(container):
    def sql(program, ok=True):
        result = docker('exec', '-i', container, 'psql', '-XqAt', '-U', 'trip_app', '-d',
                        'trip_db', '-v', 'ON_ERROR_STOP=1', data=program, check=False)
        if (result.returncode == 0) != ok:
            raise RuntimeError(result.stderr or 'Expected rejection')
        return result.stdout.strip() if ok else result.stderr

    for _ in range(60):
        if docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', check=False).returncode == 0:
            break
        time.sleep(0.5)
    else:
        raise RuntimeError('PostgreSQL did not start')
    docker('exec', '-i', container, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
           data='CREATE USER trip_app; CREATE DATABASE trip_db OWNER trip_app;')
    raw = (TRIP / 'V001.sql').read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    # Missing receipt configuration must roll back the entire baseline.
    if 'migration_sha256' not in sql(raw.decode(), ok=False):
        raise RuntimeError('Expected missing checksum to block the baseline')
    if sql("SELECT to_regclass('public.trips') IS NULL;") != 't':
        raise RuntimeError('Partial schema after failure')
    program = f"SET wolfari.migration_sha256 = '{sha}';\n" + raw.decode()
    sql(program)
    sql("""
    INSERT INTO trips(name,start_at,end_at,timezone,created_by_user_id)
    VALUES ('Synthetic', now(), now()+interval '1 day','Asia/Ho_Chi_Minh',gen_random_uuid());
    INSERT INTO selected_locations(trip_id,name,created_by_user_id)
    SELECT id,n,created_by_user_id FROM trips CROSS JOIN (VALUES ('A'),('B'),('A')) AS names(n);
    """)
    if sql("""SELECT version || ':' || sha256 || ':' || checksum_source FROM schema_migrations
              WHERE version='V001'; SELECT string_agg(name,',' ORDER BY name)
              FROM selected_locations WHERE position IS NULL;""") != f'V001:{sha}:executed\nA,A,B':
        raise RuntimeError('Receipt or legacy stops changed')
    if 'ck_selected_locations_position' not in sql('UPDATE selected_locations SET position=-1;', False):
        raise RuntimeError('Negative position accepted')
    if 'uq_selected_locations_position' not in sql('UPDATE selected_locations SET position=1;', False):
        raise RuntimeError('Duplicate position accepted')
    sql("""WITH seq AS (SELECT id, row_number() OVER (ORDER BY id) AS n FROM selected_locations)
           UPDATE selected_locations s SET position = seq.n FROM seq WHERE s.id=seq.id;
           UPDATE selected_locations SET position=4-position;""")
    if 'already exists' not in sql(program, False) or sql('SELECT count(*) FROM schema_migrations;') != '1':
        raise RuntimeError('Duplicate execution not rejected')
    print('PASS PostgreSQL 17: V001, transactional rollback, exact receipt, legacy A/B/A, constraints, reorder, replay')


if __name__ == '__main__':
    name = 'wolfari-baseline-lab-' + secrets.token_hex(8)
    cid = docker('run', '--pull=never', '--rm', '-d', '--network', 'none', '--name', name,
                 '--tmpfs', '/var/lib/postgresql/data:rw,size=512m', '-e',
                 'POSTGRES_HOST_AUTH_METHOD=trust', IMAGE).stdout.strip()
    try:
        rehearse(cid)
    finally:
        docker('rm', '-f', cid)
