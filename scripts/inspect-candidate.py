"""Read a pinned Actions ZIP and inspect tar contents without extracting its tree."""
from hashlib import file_digest
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tarfile
from zipfile import ZipFile

LIMIT = 1024 ** 3
BE, WEB = 'Wolfari-backend', 'Wolfari-web-new'
MANIFEST = 'release-manifest.json'


def check(condition):
    if not condition:
        raise ValueError('Invalid candidate')


def unique(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs))
    return result


def inspect_tar(archive, receipt):
    files, seen, total = {}, set(), 0
    manifest = None
    with tarfile.open(archive, 'r|gz') as tar:
        for item in tar:
            path = PurePosixPath(item.name)
            check(path.parts and item.name.rstrip('/') == path.as_posix()
                  and '\\' not in item.name and '..' not in path.parts
                  and (path.parts[0] in (BE, WEB) or item.name == MANIFEST)
                  and not {'.git', '.local', 'node_modules', '.env'}.intersection(path.parts))
            check(path not in seen and len(seen) < 60000 and not item.mode & 0o6022)
            seen.add(path)
            if item.isdir():
                continue
            total += item.size
            check(item.isreg() and 0 <= item.size <= total <= LIMIT and len(files) <= 50000)
            with tar.extractfile(item) as content:
                if item.name == MANIFEST:
                    check(item.size < 16 * 1024 * 1024)
                    manifest = json.loads(content.read(), object_pairs_hook=unique)
                else:
                    files[item.name] = file_digest(content, 'sha256').hexdigest()
    check(manifest and manifest['kind'] == 'paired-prebuilt-v2'
          and manifest['platform'] == 'linux/amd64'
          and manifest['repositories'] == {BE: receipt['backend'], WEB: receipt['web']}
          and manifest['files'] == files)
    required = {BE + '/scripts/cli-entrypoint.mjs', BE + '/scripts/trial-health.mjs',
                BE + '/scripts/trial.mjs', BE + '/scripts/check-release-native.mjs',
                BE + '/pnpm-lock.yaml', WEB + '/dist/index.html'}
    for app in ('api-gateway', 'automation-service', 'export-worker', 'finance-service',
                'identity-service', 'travel-intelligence-service', 'trip-workspace-service'):
        required.add(f'{BE}/apps/{app}/dist/main.js')
    for package in ('common', 'contracts', 'database', 'dss-core'):
        required.add(f'{BE}/packages/{package}/dist/index.js')
    check(required <= files.keys())
    return sorted((p, h) for p, h in files.items()
                  if re.fullmatch(r'Wolfari-backend/apps/[^/]+/migrations/V[0-9]+\.sql', p))


def inspect_zip(path, archive):
    with ZipFile(path) as z:
        entries = z.infolist()
        check(sorted(entry.orig_filename for entry in entries) == ['candidate.json', 'release.tar.gz'])
        for entry in entries:
            check(entry.file_size <= LIMIT and stat.S_IFMT(entry.external_attr >> 16)
                  in (0, stat.S_IFREG))
        check(z.getinfo('candidate.json').file_size < 4096)
        receipt = json.loads(z.read('candidate.json'), object_pairs_hook=unique)
        check(receipt['size'] == z.getinfo('release.tar.gz').file_size)
        with z.open('release.tar.gz') as source, archive.open('xb') as output:
            shutil.copyfileobj(source, output)
    with archive.open('rb') as f:
        check(file_digest(f, 'sha256').hexdigest() == receipt['digest'])
    return {'receipt': receipt, 'schema': inspect_tar(archive, receipt)}


if __name__ == '__main__':
    print(json.dumps(inspect_zip(Path(sys.argv[1]), Path(sys.argv[2]))))
