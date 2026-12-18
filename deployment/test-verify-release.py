"""Offline checks using only generated files and a private temporary directory."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import platform
import runpy
import tarfile
from tempfile import TemporaryDirectory
import unittest

verify = runpy.run_path(str(Path(__file__).with_name('verify-release.py')))['read_release']
TARGET = {'x86_64': 'linux/amd64', 'aarch64': 'linux/arm64'}[platform.machine()]
OTHER = 'linux/arm64' if TARGET == 'linux/amd64' else 'linux/amd64'
BE, WEB = 'Wolfari-backend', 'Wolfari-web-new'
B, W = 'a' * 40, 'b' * 40
PAYLOAD = b'fixture'
ENTRY = WEB + '/dist/index.html'


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.out = self.base / 'pair'
        self.archive = self.base / 'release.tar.gz'
        files = [ENTRY, BE + '/pnpm-lock.yaml', BE + '/scripts/trial.mjs',
                 BE + '/scripts/check-release-native.mjs']
        files += [f'{BE}/apps/{app}/dist/main.js' for app in (
            'api-gateway', 'automation-service', 'export-worker', 'finance-service',
            'identity-service', 'travel-intelligence-service', 'trip-workspace-service')]
        files += [f'{BE}/packages/{p}/dist/index.js' for p in ('common', 'contracts', 'database', 'dss-core')]
        self.manifest = dict(kind='paired-prebuilt-v2', platform=TARGET,
                             repositories={BE: B, WEB: W},
                             files={name: sha256(PAYLOAD).hexdigest() for name in files})

    def pack(self, extra=None):
        with tarfile.open(self.archive, 'w:gz') as tar:
            for name in list(self.manifest['files']) + ['release-manifest.json']:
                data = json.dumps(self.manifest).encode() if name == 'release-manifest.json' else PAYLOAD
                item = tarfile.TarInfo(name)
                item.size = len(data)
                tar.addfile(item, BytesIO(data))
            if extra:
                tar.addfile(extra)
        return sha256(self.archive.read_bytes()).hexdigest()

    def check(self, digest, target=TARGET, web=W):
        verify(self.archive, digest, B, web, self.out, target)

    def test_architecture(self):
        with self.assertRaisesRegex(ValueError, 'host platform'):
            self.check(self.pack(), OTHER)
        self.manifest['platform'] = OTHER
        with self.assertRaisesRegex(ValueError, 'release platform'):
            self.check(self.pack())
        del self.manifest['platform']
        with self.assertRaisesRegex(ValueError, 'release platform'):
            self.check(self.pack())
        self.manifest['kind'] = 'paired-prebuilt-v1'
        with self.assertRaisesRegex(ValueError, 'Platform-aware'):
            self.check(self.pack())
        self.assertFalse(self.out.exists())

    def test_digest_and_sha(self):
        digest = self.pack()
        with self.assertRaisesRegex(ValueError, 'Archive checksum'):
            self.check('0' * 64)
        with self.assertRaisesRegex(ValueError, 'SHA pair'):
            self.check(digest, web='0' * 40)
        self.assertFalse(self.out.exists())

    def test_manifest_hash(self):
        self.manifest['files'][ENTRY] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'File checksum'):
            self.check(self.pack())

    def test_incomplete_manifest(self):
        del self.manifest['files'][BE + '/apps/finance-service/dist/main.js']
        with self.assertRaisesRegex(ValueError, 'Missing runtime'):
            self.check(self.pack())

    def test_archive_paths_and_modes(self):
        link = tarfile.TarInfo(WEB + '/link')
        link.type = tarfile.SYMTYPE
        link.linkname = ENTRY
        writable = tarfile.TarInfo(BE + '/writable')
        writable.mode = 0o666
        for bad, message in [(link, 'non-regular'), (writable, 'permissions'),
                             (tarfile.TarInfo(BE + '/../outside'), 'Unsafe path'),
                             (tarfile.TarInfo('/outside'), 'Unsafe path'),
                             (tarfile.TarInfo(ENTRY), 'Duplicate'),
                             (tarfile.TarInfo(BE + '/.env'), 'Runtime data')]:
            with self.subTest(name=bad.name), self.assertRaisesRegex(ValueError, message):
                self.check(self.pack(bad))
        self.assertFalse(self.out.exists())

    def prepared(self):
        digest = self.pack()
        self.check(digest)
        (self.out / '.prepared').write_text(digest)
        self.check(digest)
        return digest

    def test_symlink_parent(self):
        digest = self.prepared()
        parent = (self.out / ENTRY).parent
        parent.rename(self.base / 'outside')
        parent.symlink_to(self.base / 'outside', target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'Untrusted release'):
            self.check(digest)

    def test_changed_permissions(self):
        digest = self.prepared()
        (self.out / ENTRY).chmod(0o666)
        with self.assertRaisesRegex(ValueError, 'permissions'):
            self.check(digest)

    def test_added_public_file(self):
        digest = self.prepared()
        (self.out / WEB / 'dist' / 'extra.js').write_bytes(PAYLOAD)
        with self.assertRaisesRegex(ValueError, 'Unexpected Web asset'):
            self.check(digest)


if __name__ == '__main__':
    unittest.main(verbosity=2)
