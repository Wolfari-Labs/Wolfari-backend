#!/usr/bin/env python3
"""Rehearse Travel V013 -> V014 with synthetic records in a disposable offline PostgreSQL."""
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
FOLDER = base.ROOT / 'apps/travel-intelligence-service/migrations'
SEED = base.SEEDS['travel'] + """
    INSERT INTO poi_curation_releases(id,snapshot_id,manifest,is_active,activated_at)
    SELECT 'lab-release',id,'{}',true,now() FROM poi_snapshots;
    INSERT INTO poi_hours(release_id,wolfari_key,hours,windows,source,reference,collected_on)
    VALUES ('lab-release','legacy-null','24/7','[{}]','website','fixture','2026-12-24');"""
KEPT = ['pois', 'poi_hours', 'poi_curation_releases']


def rehearse(cid):
    for _ in range(60):
        if not docker('exec', cid, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', check=False).returncode:
            break
        time.sleep(0.5)
    else:
        raise RuntimeError('PostgreSQL unavailable')
    docker('exec', '-i', cid, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
           data='CREATE USER travel_app; CREATE DATABASE travel_db OWNER travel_app;')

    def sql(text, expect_error=False):
        result = docker('exec', '-i', cid, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                        '-U', 'travel_app', '-d', 'travel_db', data=text, check=False)
        require((result.returncode != 0) == expect_error, result.stderr or 'Expected SQL rejection')
        return result.stderr if expect_error else result.stdout.strip()

    def preflight():
        return sql(window.forward_query('travel', window.FORWARD_66_CHECKS).decode())

    def program(version):
        raw = (FOLDER / (version + '.sql')).read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        prefix = f"SET wolfari.migration_receipts = '{json.dumps(receipts)}';\n" if version == 'V010' else ''
        prefix += f"SET wolfari.migration_sha256 = '{sha}';\n" if version >= 'V010' else ''
        receipts[version] = {'sha256': sha, 'source': 'executed'}
        return prefix + raw.decode()

    receipts = {}
    for i in range(1, 14):
        sql(program(f'V{i:03d}'))
    sql(SEED)
    require(preflight() == 't', 'Preflight')
    # The two new columns are nullable, so every earlier value must read back unchanged.
    rows = {table: sql(f"SELECT to_jsonb(t) - 'approved_by' - 'approved_on' FROM {table} t;") for table in KEPT}
    forward = program('V014')
    require('division by zero' in sql(forward.replace('COMMIT;', 'SELECT 1/0; COMMIT;'), True), 'Injected failure missing')
    require(sql('SELECT count(*) FROM schema_migrations;') == '13' and preflight() == 't', 'Partial migration')
    sql(forward)
    require(preflight() == 'f', 'Stale preflight accepted')
    require(sql("SELECT version||':'||sha256 FROM schema_migrations ORDER BY version;").splitlines()
            == [f"{v}:{r['sha256']}" for v, r in receipts.items()], 'Checksums')
    for table, before in rows.items():
        require(before and before == sql(f"SELECT to_jsonb(t) - 'approved_by' - 'approved_on' FROM {table} t;"),
                'Existing data changed: ' + table)
    insert = """BEGIN; INSERT INTO poi_planning(release_id,wolfari_key,main_key,province_code,priority,duration_min,source,decided_by)
        VALUES ('lab-release','copy','%s','48',5,60,'fixture','team:2026-12-27'),
               ('lab-release','main',NULL,'48',%s,60,'fixture','team:2026-12-27'); COMMIT;"""
    require('fk_poi_planning_main' in sql(insert % ('nowhere', 5), True), 'Orphan duplicate accepted')
    require('ck_poi_planning_priority' in sql(insert % ('main', 6), True), 'Invalid priority accepted')
    sql(insert % ('main', 5))
    require('ck_poi_curation_release_approval' in sql("UPDATE poi_curation_releases SET approved_by='x';", True),
            'Approval without a date accepted')
    print('PASS 65 -> 66, transactional failure, record preservation, receipts, constraints')


if __name__ == '__main__':
    container = docker('run', '--pull=never', '--rm', '-d', '--network', 'none',
                       '--name', 'wolfari-forward-lab-' + secrets.token_hex(8),
                       '--tmpfs', '/var/lib/postgresql/data:rw,size=512m', '-e',
                       'POSTGRES_HOST_AUTH_METHOD=trust', base.IMAGE).stdout.strip()
    try:
        rehearse(container)
    finally:
        docker('rm', '-f', container)
