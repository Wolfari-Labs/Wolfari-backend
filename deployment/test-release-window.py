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
