#!/usr/bin/env python3
"""Offline ownership and migration checks. No privileged paths, service or database."""
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = spec_from_file_location('window', Path(__file__).with_name('release-window.py'))
window = module_from_spec(spec)
spec.loader.exec_module(window)


class WindowTest(unittest.TestCase):
    def test_only_the_verified_installed_dss_package_can_upgrade_identity(self):
        digest = '7a5ad2c808d52b4ce3705e35bd9b37cdbb16d10d5b80667ff0c4d1a30b57d19b'
        active = dict(schema=window.SCHEMA_66, digest=digest)
        self.assertEqual(window.migration_plan(active, window.SCHEMA_67), 'FORWARD_67')
        self.assertIsNone(window.migration_plan(active, window.SCHEMA_66))
        for other in (window.RELEASE_65, '0'*64, digest[:-1] + '0',
                      '9a580b25b511cda48b8befa27ecb62e3fb3f7ed1d4ab32e76eff8130b5c22026'):
            with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
                window.migration_plan(dict(active, digest=other), window.SCHEMA_67)
        with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
            window.migration_plan(dict(active, schema=window.SCHEMA_65), window.SCHEMA_67)

    def test_only_the_reviewed_one_way_schema_delta_is_supported(self):
        root = Path(__file__).resolve().parents[1]
        files = sorted(['Wolfari-backend/' + path.relative_to(root).as_posix(),
                        window.hashlib.sha256(path.read_bytes()).hexdigest()]
                       for path in root.glob('apps/*/migrations/V[0-9]*.sql'))
        def fingerprint(items):
            return window.hashlib.sha256(json.dumps(items, separators=(',', ':')).encode()).hexdigest()
        # Identity V004 is staged for a separate, later maintenance window.
        pending = ['Wolfari-backend/apps/identity-service/migrations/V004.sql',
                   '5044ffdd02a50da7116606c24621daa58d6fb1f5e3466376f419b3a534540621']
        self.assertIn(pending, files)
        self.assertEqual(fingerprint(files), window.SCHEMA_67)
        installed = dict(schema=window.SCHEMA_66, digest='1'*64)
        for pin in (None, '', '1'*63, '2'*64):
            with patch.object(window, 'RELEASE_66', pin), self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
                window.migration_plan(installed, window.SCHEMA_67)
        with patch.object(window, 'RELEASE_66', installed['digest']):
            self.assertEqual(window.migration_plan(installed, window.SCHEMA_67), 'FORWARD_67')
            for candidate in (window.SCHEMA_65, '0'*64):
                with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
                    window.migration_plan(installed, candidate)
        with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
            window.migration_plan(dict(schema=window.SCHEMA_65, digest=window.RELEASE_65), fingerprint(files))
        files = [row for row in files if row != pending]
        # Pin every added path and each complete inventory.
        planning = 'Wolfari-backend/apps/travel-intelligence-service/migrations/V014.sql'
        self.assertIn(planning, [row[0] for row in files])
        self.assertEqual(fingerprint(files), window.SCHEMA_66)
        current = dict(schema=window.SCHEMA_65, digest=window.RELEASE_65)
        self.assertEqual(window.migration_plan(current, window.SCHEMA_66), 'FORWARD_66')
        self.assertIsNone(window.migration_plan(current, window.SCHEMA_65))
        for source, target in [(dict(current, digest=window.RELEASE_59), window.SCHEMA_66), (current, window.V026),
                               (dict(schema=window.V026, digest=window.RELEASE_59), window.SCHEMA_66)]:
            with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
                window.migration_plan(source, target)
        files = [row for row in files if row[0] != planning]
        unreleased = ['Wolfari-backend/apps/automation-service/migrations/V012.sql',
                      'Wolfari-backend/apps/finance-service/migrations/V010.sql',
                      'Wolfari-backend/apps/travel-intelligence-service/migrations/V011.sql',
                      'Wolfari-backend/apps/travel-intelligence-service/migrations/V012.sql',
                      'Wolfari-backend/apps/travel-intelligence-service/migrations/V013.sql',
                      'Wolfari-backend/apps/trip-workspace-service/migrations/V027.sql']
        self.assertEqual([row[0] for row in files if row[0] in unreleased], unreleased)
        reviewed = [row for row in files if row[0] not in unreleased]
        added = 'Wolfari-backend/apps/trip-workspace-service/migrations/V026.sql'
        old = [row for row in reviewed if row[0] != added]
        self.assertEqual(fingerprint(old), window.V025)
        self.assertEqual(fingerprint(reviewed), window.V026)
        self.assertEqual(fingerprint(files), window.SCHEMA_65)
        current = dict(schema=window.V026, digest=window.RELEASE_59)
        self.assertEqual(window.migration_plan(current, fingerprint(files)), 'FORWARD_65')
        for target in [fingerprint(files[:-1]), window.V025, '0'*64]:
            with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
                window.migration_plan(current, target)
        active = dict(schema=window.V025, digest=window.V025_RELEASE)
        self.assertEqual(window.migration_plan(active, window.V026), 'TRIP_V026')
        self.assertIsNone(window.migration_plan(active, window.V025))
        for source, target in [(active, '0'*64), (dict(active, digest='0'*64), window.V026),
                               (active, fingerprint(files)),
                               (dict(active, schema=window.V026), fingerprint(files)),
                               (dict(active, schema=window.V026), window.V025)]:
            with self.assertRaisesRegex(ValueError, 'SCHEMA_CHANGED'):
                window.migration_plan(source, target)

    def test_forward_read_only_drift_and_separate_approval(self):
        with patch.object(window.subprocess, 'run') as run:
            run.return_value = window.subprocess.CompletedProcess([], 0, b't')
            window.check_forward()
            self.assertEqual(run.call_count, 4)
            window.check_forward(window.FORWARD_66_CHECKS)
            self.assertEqual(run.call_count, 5)
            window.check_forward(window.FORWARD_67_CHECKS)
            self.assertEqual(run.call_count, 6)
            self.assertIn(b'device_label', run.call_args.kwargs['input'])
            for call in run.call_args_list:
                sql = call.kwargs['input']
                self.assertTrue(sql.startswith(b'BEGIN TRANSACTION READ ONLY;'))
                self.assertTrue(sql.strip().endswith(b'ROLLBACK;'))
            for code, output in [(1, b't'), (0, b''), (0, b'f'), (0, b't\nt')]:
                run.return_value = window.subprocess.CompletedProcess([], code, output)
                with self.assertRaisesRegex(ValueError, 'FORWARD_SCHEMA_DRIFT'):
                    window.check_forward()
        with patch.object(window, 'marker') as marker:
            for op in ['open', 'open-v026']:
                with self.assertRaisesRegex(ValueError, 'MIGRATION_CONFIRMATION_REQUIRED'):
                    window.approvals(op, self.digest, self.token, 'FORWARD_65')
            marker.assert_not_called()
            window.approvals('open-65', self.digest, self.token, 'FORWARD_65')
            self.assertEqual(marker.call_count, 2)
            for op, migration in [('open-65', 'FORWARD_66'), ('open-66', 'FORWARD_65'), ('open', 'FORWARD_66')]:
                with self.assertRaisesRegex(ValueError, 'MIGRATION_CONFIRMATION_REQUIRED'):
                    window.approvals(op, self.digest, self.token, migration)
            window.approvals('open-66', self.digest, self.token, 'FORWARD_66')
            self.assertEqual(marker.call_count, 4)
            for op in ('open', 'open-65', 'open-66', 'open-v026'):
                with self.assertRaisesRegex(ValueError, 'MIGRATION_CONFIRMATION_REQUIRED'):
                    window.approvals(op, self.digest, self.token, 'FORWARD_67')
            with self.assertRaisesRegex(ValueError, 'MIGRATION_CONFIRMATION_REQUIRED'):
                window.approvals('open-67', self.digest, self.token, 'FORWARD_66')
            window.approvals('open-67', self.digest, self.token, 'FORWARD_67')
            self.assertEqual(marker.call_count, 6)

    def test_live_trip_check_is_read_only_and_rejects_drift(self):
        with patch.object(window.subprocess, 'run') as run:
            for code, output in [(1, b't'), (0, b''), (0, b'f'), (0, b't\nt')]:
                run.return_value = window.subprocess.CompletedProcess([], code, output)
                with self.assertRaisesRegex(ValueError, 'TRIP_SCHEMA_DRIFT'):
                    window.check_trip_v025()
            run.return_value = window.subprocess.CompletedProcess([], 0, b't\n')
            window.check_trip_v025()
            self.assertIn(b'BEGIN TRANSACTION READ ONLY;', run.call_args.kwargs['input'])
            self.assertTrue(run.call_args.kwargs['input'].strip().endswith(b'ROLLBACK;'))

    def test_migration_pair_is_explicit_and_recoverable(self):
        primary, secondary = self.root / 'approved', self.root / 'migrations'
        primary.mkdir()
        secondary.mkdir()
        def owner(path):
            info = list(path.lstat())
            info[4:6] = [0, 0]
            return os.stat_result(info)
        def apply(op, kind='TRIP_V026'):
            window.approvals(op, self.digest, self.token, kind)
        with patch.object(window, 'CONTROL', self.root), patch.object(window, 'trusted', owner):
            apply('plan')
            with self.assertRaisesRegex(ValueError, 'MIGRATION_CONFIRMATION_REQUIRED'):
                apply('open')
            with self.assertRaisesRegex(ValueError, 'CURRENT_CHANGED'):
                apply('open-v026', None)
            self.assertFalse(any(primary.iterdir()) or any(secondary.iterdir()))
            (primary / 'foreign').touch()
            with self.assertRaisesRegex(ValueError, 'EXISTING_APPROVAL'):
                apply('open-v026')
            self.assertFalse(any(secondary.iterdir()))
            (primary / 'foreign').unlink()
            apply('open-v026')
            for folder in (primary, secondary):
                self.assertEqual(os.getxattr(folder / self.digest, window.OWNER), self.token.encode())
            with self.assertRaisesRegex(ValueError, 'NOT_OUR_APPROVAL'):
                window.approvals('close', self.digest, '0'*32)
            apply('close')
            apply('close')
            window.marker(secondary, 'open', self.digest, self.token)
            apply('close')
            self.assertFalse(any(primary.iterdir()) or any(secondary.iterdir()))

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.digest = 'e' * 64
        self.token = 'f' * 32
        self.file = self.root / self.digest

    def marker(self, operation):
        window.marker(self.root, operation, self.digest, self.token)

    def test_exclusive_and_session_owned(self):
        self.marker('open')
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        with self.assertRaisesRegex(ValueError, 'EXISTING_APPROVAL'):
            self.marker('open')
        # Only substitute the uid/gid of the unprivileged test user.
        st = self.file.lstat()
        info = os.stat_result((st.st_mode, st.st_ino, st.st_dev, st.st_nlink, 0, 0, 0, 0, 0, 0))
        with patch.object(window, 'trusted', return_value=info):
            with self.assertRaisesRegex(ValueError, 'NOT_OUR_APPROVAL'):
                window.marker(self.root, 'close', self.digest, 'c' * 32)
            self.assertTrue(self.file.exists())
            self.marker('close')
            self.marker('close')
            self.assertFalse(self.file.exists())

    def test_symlink_and_unknown_files_retained(self):
        other = self.root / 'other'
        other.touch()
        self.file.symlink_to(other)
        for operation in ['open', 'close']:
            with self.assertRaises(ValueError):
                self.marker(operation)
        self.assertTrue(other.exists() and self.file.is_symlink())

    def test_xattr_failure_never_grants(self):
        with patch.object(os, 'setxattr', side_effect=OSError):
            with self.assertRaises(OSError):
                self.marker('open')
        self.assertFalse(self.file.exists())

    def test_pending_drift_failure_or_silent_exit_block_the_window(self):
        with patch.object(window.subprocess, 'run') as run:
            for code, output in [(0, b'yes'), (0, b''), (1, b'no'), (0, b'legacy')]:
                run.return_value = window.subprocess.CompletedProcess([], code, output)
                with self.assertRaisesRegex(ValueError, 'SCHEMA_OR_CONFIG_BLOCKED'):
                    window.check_schema(self.root)
            run.return_value = window.subprocess.CompletedProcess([], 0, b'no\n')
            window.check_schema(self.root)

    def test_host_audit_errors_never_return_raw_diagnostics(self):
        scripts = self.root / 'Wolfari-backend/scripts'
        scripts.mkdir(parents=True)
        files = {}
        for name in ('trial.mjs', 'config.mjs'):
            (scripts / name).write_bytes(b'fixture')
            files['Wolfari-backend/scripts/' + name] = window.hashlib.sha256(b'fixture').hexdigest()
        (self.root / 'release-manifest.json').write_text(json.dumps({'files': files}))
        with patch.object(window, 'trusted'), patch.object(window, 'ENV_AUDIT_B64', 'YWJj', create=True), \
                patch.object(window.subprocess, 'run') as run:
            for status, issue in [('INVALID', 'missing'), ('UNKNOWN', 'unknown'), ('OK', 'invalid')]:
                output = json.dumps(dict(status=status, issues=[dict(status=issue, key='CANARY')]))
                run.return_value = window.subprocess.CompletedProcess([], 0, output.encode())
                with self.assertRaisesRegex(ValueError, '^CONFIG_AUDIT_BLOCKED$'):
                    window.check_configuration(self.root)
            result = b'{"status":"OK","issues":[{"status":"deprecated","key":"CANARY"}]}'
            run.return_value = window.subprocess.CompletedProcess([], 0, result)
            self.assertEqual(window.check_configuration(self.root), {'deprecated': 1, 'unknown': 0})
            (scripts / 'config.mjs').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'HOST_VALIDATOR_MISMATCH'):
                window.check_configuration(self.root)

    def test_exit_zero_without_complete_health_evidence_is_not_success(self):
        with patch.object(window, 'trusted'), patch.object(window.subprocess, 'run') as run:
            for output in (b'', b'{"ok":true,"results":[]}'):
                run.return_value = window.subprocess.CompletedProcess([], 0, output)
                with self.assertRaisesRegex(ValueError, 'HOST_NOT_READY'):
                    window.check_services()

    def test_current_format_and_schema(self):
        release = self.root / ('a' * 12 + '-' + 'b' * 12)
        release.mkdir()
        (release / '.prepared').write_text(self.digest)
        data = {'repositories': {'Wolfari-backend': 'a'*40, 'Wolfari-web-new': 'b'*40},
                'kind': 'paired-prebuilt-v2', 'platform': 'linux/amd64', 'files': {}}
        with patch.object(window, 'trusted'):
            manifest = release / 'release-manifest.json'
            manifest.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, 'MISSING_SCHEMA'):
                window.version(release)
            data['files']['Wolfari-backend/apps/trip/migrations/V001.sql'] = 'c' * 64
            manifest.write_text(json.dumps(data))
            first = window.version(release)
            data['files']['Wolfari-backend/apps/trip/migrations/V002.sql'] = 'd' * 64
            manifest.write_text(json.dumps(data))
            self.assertNotEqual(window.version(release)['schema'], first['schema'])


if __name__ == '__main__':
    unittest.main()
