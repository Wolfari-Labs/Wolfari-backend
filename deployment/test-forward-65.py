#!/usr/bin/env python3
"""Rehearse the exact production delta with synthetic records in a disposable offline PostgreSQL."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import hashlib
import json
import secrets
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'postgres:17.11-alpine3.24@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24'
# Parse the SQL builders from the local reviewed source on Windows without importing Linux fcntl.
spec = spec_from_file_location('window', ROOT / 'deployment/release-window.py')
window = module_from_spec(spec)
spec.loader.exec_module(window)
SERVICES = {
    'identity': ('identity-service', 3, 3, 3),
    'trip': ('trip-workspace-service', 25, 26, 27),
    'travel': ('travel-intelligence-service', 10, 10, 13),
    'finance': ('finance-service', 9, 9, 10),
    'automation': ('automation-service', 11, 11, 12),
}
SEEDS = {
    'trip': """INSERT INTO trips(name,start_at,end_at,timezone,created_by_user_id)
        VALUES ('Test',now(),now()+interval '1 day','Asia/Ho_Chi_Minh',gen_random_uuid());
        INSERT INTO selected_locations(trip_id,name,created_by_user_id,position)
        SELECT id,n,created_by_user_id,p FROM trips CROSS JOIN (VALUES ('A',1),('B',2),('A',3)) AS t(n,p);""",
    'travel': """INSERT INTO poi_snapshots(version,manifest,is_active) VALUES ('lab','{}',true);
        INSERT INTO pois(snapshot_id,wolfari_key,tier,name_vi,search_text,category,latitude,longitude,confidence,license)
        SELECT id,'legacy-null',9,'Test','test','other',16,108,1,'fixture' FROM poi_snapshots;""",
    'finance': """INSERT INTO funds(trip_id,holder_user_id) VALUES(gen_random_uuid(),gen_random_uuid());
        INSERT INTO contribution_requests(fund_id,title,created_by_user_id) SELECT id,'Test',holder_user_id FROM funds;
        INSERT INTO contributions(request_id,fund_id,member_user_id,amount,destination_snapshot,destination_version)
        SELECT id,fund_id,created_by_user_id,9007199254740993,'{}',1 FROM contribution_requests;""",
    'automation': """INSERT INTO notification_preferences(user_id,push_enabled,email_enabled)
        VALUES (gen_random_uuid(),false,true);""",
}
TABLES = {'trip': ['trips', 'selected_locations'], 'travel': ['poi_snapshots', 'pois'],
          'finance': ['funds', 'contribution_requests', 'contributions'], 'automation': ['notification_preferences']}


def docker(*args, data=None, check=True):
    return subprocess.run(['docker', *args], input=data, text=True, encoding='utf-8',
                          capture_output=True, check=check, timeout=90)


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def rehearse(cid):
    for _ in range(60):
        if not docker('exec', cid, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', check=False).returncode:
            break
        time.sleep(0.5)
    else:
        raise RuntimeError('PostgreSQL unavailable')
    before, after = [], []
    for service, (app, receipt, old, target) in SERVICES.items():
        user, db = service + '_app', service + '_db'
        docker('exec', '-i', cid, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
               data=f'CREATE USER {user}; CREATE DATABASE {db} OWNER {user};')

        def sql(text, expect_error=False):
            result = docker('exec', '-i', cid, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                            '-U', user, '-d', db, data=text, check=False)
            require((result.returncode != 0) == expect_error, result.stderr or 'Expected SQL rejection')
            return result.stderr if expect_error else result.stdout.strip()

        def snapshot():
            return {table: sql(f'SELECT to_jsonb(t) FROM {table} t ORDER BY 1;')
                    for table in TABLES.get(service, [])}

        receipts = {}
        for i in range(1, target + 1):
            version = f'V{i:03d}'
            path = ROOT / 'apps' / app / 'migrations' / (version + '.sql')
            raw = path.read_bytes()
            sha = hashlib.sha256(raw).hexdigest()
            entry = ['Wolfari-backend/' + path.relative_to(ROOT).as_posix(), sha]
            after.append(entry)
            if i <= old:
                before.append(entry)
            prefix = ''
            if i == receipt:
                prefix = f"SET wolfari.migration_receipts = '{json.dumps(receipts)}';\n"
            if i >= receipt:
                prefix += f"SET wolfari.migration_sha256 = '{sha}';\n"
            program = prefix + raw.decode()
            if i == old + 1:
                sql(SEEDS[service])
                require(sql(window.forward_query(service).decode()) == 't', service + ' preflight')
                original = snapshot()
            if i > old:
                # Simulate an error after DDL, before COMMIT. Nothing in that file may persist.
                require('division by zero' in sql(program.replace('COMMIT;', 'SELECT 1/0; COMMIT;'), True),
                        'Injected failure missing')
                require(sql('SELECT count(*) FROM schema_migrations;') == str(i - 1), 'Partial receipt')
            sql(program)
            receipts[version] = {'sha256': sha, 'source': 'executed'}
        expected = [f"{v}:{r['sha256']}" for v, r in receipts.items()]
        require(sql("SELECT version||':'||sha256 FROM schema_migrations ORDER BY version;").splitlines()
                == expected, service + ' checksums')
        if old != target:
            require(sql(window.forward_query(service).decode()) == 'f', 'Stale preflight accepted')
            for table, records in original.items():
                data = snapshot()[table]
                require(records and (records == data or
                        (table == 'contributions' and json.loads(data) == dict(json.loads(records),
                            replaces_contribution_id=None))), 'Existing data changed: ' + table)
            if service == 'finance':
                require('uq_contributions_2' in sql(SEEDS[service].split(';')[-2] + ';', True),
                        'Duplicate contribution was not rejected by the partial index')
        print(service, old, '->', target, 'OK')
    for entries, pin in [(before, window.V026), (after, window.SCHEMA_65)]:
        require(hashlib.sha256(json.dumps(sorted(entries), separators=(',', ':')).encode()).hexdigest()
                == pin, 'Wrong inventory')
    print('PASS 59 -> 65, six transactional failures, record preservation, receipts, forward guards')


if __name__ == '__main__':
    container = docker('run', '--pull=never', '--rm', '-d', '--network', 'none',
                       '--name', 'wolfari-forward-lab-' + secrets.token_hex(8),
                       '--tmpfs', '/var/lib/postgresql/data:rw,size=512m', '-e',
                       'POSTGRES_HOST_AUTH_METHOD=trust', IMAGE).stdout.strip()
    try:
        rehearse(container)
    finally:
        docker('rm', '-f', container)
