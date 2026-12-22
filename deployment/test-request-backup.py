#!/usr/bin/env python3
"""Offline checks for the only allowed maintenance request. No VPS, systemd or real process."""
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path, PurePosixPath
import shlex
import stat
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

here = Path(__file__).resolve().parent
spec = spec_from_file_location('request_backup', here / 'request-backup.py')
backup = module_from_spec(spec)
# Purposely fail if module import or a future refactor spawns a process outside the mock.
with patch.object(subprocess, 'Popen', side_effect=AssertionError('process forbidden')), \
        patch.dict(sys.modules, {'fcntl': Mock()} if os.name == 'nt' else {}):
    spec.loader.exec_module(backup)

unit = '/etc/systemd/system/wolfari-backup.service'
active = '/srv/wolfari/releases/' + 'a' * 12 + '-' + 'b' * 12
script = active + '/Wolfari-backend/deployment/backup.sh'
digest = 'd' * 64
validate_setup = backup.validate_setup
start = ('/usr/bin/systemctl', 'start', '--no-block', 'wolfari-backup.service')


class RequestTest(unittest.TestCase):
    def setUp(self):
        # Path operations stay in this dictionary even if the tests run as root on Linux.
        self.contents = {
            unit: (here / 'wolfari-backup.service').read_bytes().replace(b'\r\n', b'\n'),
            script: (here / 'backup.sh').read_bytes().replace(b'\r\n', b'\n'),
            active + '/.prepared': (digest + '\n').encode(),
            '/etc/wolfari/trial-instance.json': json.dumps({
                'project': 'wolfari-production', 'profile': 'single-host-production',
                'origin': 'https://wolfari.thepiece.io.vn',
            }).encode(),
        }
        self.modes = {}
        self.markers = set()
        self.resolves = [active, active]
        self.properties = {
            'FragmentPath': unit, 'DropInPaths': '', 'ActiveState': 'inactive',
            'NeedDaemonReload': 'no',
        }
        self.target = 'active'
        self.calls = []
        self.timeout = False
        case = self

        class TestPath(PurePosixPath):
            def glob(self, pattern):
                case.assertEqual(pattern, '*.age.partial')
                return iter(case.partials)

            def lstat(self):
                path = str(self)
                mode = stat.S_IFREG | 0o600 if path in case.contents else stat.S_IFDIR | 0o755
                info = dict(st_mode=mode, st_uid=0, st_gid=0, st_nlink=1,
                            st_size=len(case.contents.get(path, b'')))
                info.update(case.modes.get(path, {}))
                return SimpleNamespace(**info)

            def read_bytes(self):
                return case.contents[str(self)]

            def read_text(self, *args, **kwargs):
                return self.read_bytes().decode()

            def resolve(self, strict=False):
                case.assertEqual(str(self), '/srv/wolfari/current')
                case.assertTrue(strict)
                return TestPath(case.resolves.pop(0))

            def iterdir(self):
                case.assertIn(str(self), ['/etc/wolfari-release/approved',
                                          '/etc/wolfari-release/migrations'])
                if self.name in case.markers:
                    yield self / digest

        self.path = TestPath
        self.enter(patch.object(subprocess, 'Popen', side_effect=AssertionError('process forbidden')))
        self.enter(patch.object(backup, 'Path', TestPath))
        self.enter(patch.object(backup.os, 'geteuid', return_value=0, create=True))
        self.guard = self.enter(patch.object(backup, 'validate_setup'))
        self.enter(patch.object(backup.subprocess, 'run', side_effect=self.run_systemctl))

    def enter(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def run_systemctl(self, argv, **options):
        self.assertEqual(argv[0], '/usr/bin/systemctl')
        self.assertTrue(options['check'])
        self.assertTrue(options['capture_output'])
        self.assertTrue(options['text'])
        self.assertLessEqual(options['timeout'], 10)
        self.assertFalse(options.get('shell'))
        self.assertEqual(set(options['env']), {'PATH'})
        self.calls.append(argv)
        if argv[1] == 'show':
            self.assertEqual(argv[2], 'wolfari-backup.service')
            output = '\n'.join(f'{k}={v}' for k, v in self.properties.items())
        elif argv == ('/usr/bin/systemctl', 'is-active', 'wolfari.target'):
            output = self.target
        elif argv == start:
            if self.timeout:
                raise subprocess.TimeoutExpired(argv, 8)
            output = ''
        else:
            self.fail('Unexpected process request')
        return subprocess.CompletedProcess(argv, 0, output + '\n')

    def assert_refused(self, expected=digest):
        self.resolves = [active, active]
        with self.assertRaises(ValueError):
            backup.request(expected)
        self.assertNotIn(start, self.calls)

    def test_only_pinned_sources_can_queue_the_exact_unit_once(self):
        self.assertEqual(hashlib.sha256(self.contents[unit]).hexdigest(), backup.SERVICE_SHA)
        self.assertEqual(hashlib.sha256(self.contents[script]).hexdigest(), backup.SCRIPT_SHA)
        self.assertEqual(backup.request(digest), 'QUEUED')
        self.guard.assert_called_once_with(self.path(active), digest)
        self.assertEqual(self.calls[-1], start)
        self.assertEqual(self.calls.count(start), 1)

    def test_plaintext_tar_stream_is_never_sent_to_the_docker_log_driver(self):
        source = self.contents[script].decode().replace('\\\n', ' ')
        _, command = source.split('\ndocker run ')
        helper, _ = command.split('| age -r "$recipient" -o "$output.partial"')
        args = shlex.split(helper)
        self.assertEqual([s for s in args if s.startswith('--log-driver')], ['--log-driver=none'])
        self.assertEqual(args[args.index('--entrypoint') + 1], 'tar')
        self.assertEqual(args[args.index('--tmpfs') + 1],
                         '/var/lib/postgresql/data:ro,nosuid,nodev,noexec,size=1m')
        self.contents[script] = self.contents[script].replace(b' --log-driver=none', b'')
        self.assert_refused()

    def test_non_root_invalid_digest_and_wrong_receipt_are_refused(self):
        with patch.object(backup.os, 'geteuid', return_value=1000):
            self.assert_refused()
        for value in ['', 'z' * 64, 'D' * 64, digest[:-1], digest + '\n', '0' * 64]:
            with self.subTest(value=value):
                self.assert_refused(value)

    def test_wrong_profile_or_existing_deployment_authorization_is_refused(self):
        marker = '/etc/wolfari/trial-instance.json'
        source = self.contents[marker]
        for key in ['project', 'profile', 'origin']:
            with self.subTest(key=key):
                self.contents[marker] = json.dumps({**json.loads(source), key: 'wrong'}).encode()
                self.assert_refused()
        self.contents[marker] = source
        for approval in ['approved', 'migrations']:
            self.markers = {approval}
            self.assert_refused()

    def test_invalid_paths_hardlinks_permissions_and_tampering_are_refused(self):
        for location in [unit, script]:
            original = self.contents[location]
            self.contents[location] = original + b'# tampered\n'
            self.assert_refused()
            self.contents[location] = original
            for change in [{'st_mode': stat.S_IFLNK | 0o777}, {'st_mode': stat.S_IFREG | 0o622},
                           {'st_uid': 100}, {'st_nlink': 2}, {'st_size': 65537}]:
                with self.subTest(location=location, change=change):
                    self.modes = {location: change}
                    self.assert_refused()
            self.modes = {}
        for parent in ['/etc/systemd', active + '/Wolfari-backend']:
            self.modes = {parent: {'st_mode': stat.S_IFDIR | 0o775}}
            self.assert_refused()

    def test_dropins_moved_unit_busy_service_reload_and_stopped_target_refuse(self):
        for key, value in [('DropInPaths', '/tmp/untrusted.conf'), ('FragmentPath', '/other'),
                           ('NeedDaemonReload', 'yes'), ('ActiveState', 'activating')]:
            with self.subTest(key=key), patch.dict(self.properties, {key: value}):
                self.assert_refused()
        self.target = 'inactive'
        self.assert_refused()

    def test_setup_refusal_prevents_request(self):
        self.guard.side_effect = ValueError('refused')
        self.assert_refused()

    def test_setup_validates_paths_recipient_and_lock_without_stopping_services(self):
        env = '/etc/wolfari-backup.env'
        directory = '/var/backups/wolfari'
        self.contents[env] = ('AGE_RECIPIENT=age1' + 'a' * 58 + '\n').encode()
        self.modes['/srv/wolfari/current'] = {'st_mode': stat.S_IFLNK | 0o777}
        self.modes[directory] = {'st_mode': stat.S_IFDIR | 0o700}
        self.partials = []
        lock = Mock(LOCK_EX=2, LOCK_NB=4)
        with patch.dict(sys.modules, {'fcntl': lock}), \
                patch.object(backup.os, 'open', return_value=68), \
                patch.object(backup.os, 'fstat', return_value=SimpleNamespace(
                    st_uid=0, st_nlink=1, st_mode=stat.S_IFREG | 0o600)), \
                patch.object(backup.os, 'close') as close, \
                patch.object(backup.os, 'O_NOFOLLOW', 1, create=True), \
                patch.object(backup.os, 'O_NONBLOCK', 2, create=True), \
                patch.object(backup.subprocess, 'run') as age:
            validate_setup(self.path(active), digest)
            self.assertEqual(age.call_args.args[0][:2], ['/usr/bin/age', '-r'])
            self.assertEqual(age.call_args.kwargs['input'], b'')
            lock.flock.assert_called_once()
            close.assert_called_once_with(68)
            for invalid in [self.contents[env] * 2, self.contents[env] + b'EXTRA=1\n', b'AGE_RECIPIENT=age1bad\n']:
                with patch.dict(self.contents, {env: invalid}), self.assertRaises(ValueError):
                    validate_setup(self.path(active), digest)
            for name, fields in [(env, {'st_nlink': 2}), (env, {'st_mode': stat.S_IFREG | 0o644}),
                                 (directory, {'st_mode': stat.S_IFLNK | 0o700}),
                                 (active + '/.prepared', {'st_uid': 1000})]:
                with patch.dict(self.modes, {name: fields}), self.assertRaises(ValueError):
                    validate_setup(self.path(active), digest)
            self.partials = ['interrupted.age.partial']
            with self.assertRaises(ValueError):
                validate_setup(self.path(active), digest)
            self.partials = []
            age.side_effect = subprocess.CalledProcessError(1, 'age')
            with self.assertRaises(subprocess.CalledProcessError):
                validate_setup(self.path(active), digest)
            age.side_effect = None
            lock.flock.side_effect = BlockingIOError()
            with self.assertRaises(BlockingIOError):
                validate_setup(self.path(active), digest)
            self.assertNotIn(start, self.calls)

    def test_wrong_release_root_and_changed_target_refuse(self):
        for targets in [['/tmp/unrelated'], [active, active + '-changed']]:
            self.resolves = targets
            with self.assertRaises(ValueError):
                backup.request(digest)
            self.assertNotIn(start, self.calls)

    def test_ambiguous_result_never_repeats_the_request(self):
        self.timeout = True
        with self.assertRaises(subprocess.TimeoutExpired):
            backup.request(digest)
        self.assertEqual(self.calls.count(start), 1)


if __name__ == '__main__':
    unittest.main()
