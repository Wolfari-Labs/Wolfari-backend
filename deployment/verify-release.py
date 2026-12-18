#!/usr/bin/env python3
"""Verify an approved archive before exposing any release files. No package execution."""
import hashlib
import json
import os
import platform
import re
from pathlib import Path, PurePosixPath
import shutil
import stat
import sys
import tarfile
import tempfile

BACKEND = 'Wolfari-backend'
WEB = 'Wolfari-web-new'
MANIFEST = 'release-manifest.json'
LIMIT = 1024 * 1024 * 1024


def check(condition, message):
    if not condition:
        raise ValueError(message)


def unique_object(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs), 'Duplicate manifest key')
    return result


def trusted(path, directory=False):
    info = path.lstat()
    check((stat.S_ISDIR if directory else stat.S_ISREG)(info.st_mode)
          and info.st_uid == os.geteuid() and not info.st_mode & 0o6022,
          'Untrusted release path or permissions')


def read_release(archive, expected, backend_sha, web_sha, destination, target):
    native = {'x86_64': 'linux/amd64', 'aarch64': 'linux/arm64'}.get(platform.machine())
    check(platform.system() == 'Linux' and native and native == target, 'Wrong host platform')
    check(re.fullmatch('[0-9a-f]{64}', expected) and
          all(re.fullmatch('[0-9a-f]{40}', sha) for sha in (backend_sha, web_sha)), 'Invalid digest or SHA')
    destination = destination.absolute()
    check(destination.parent.resolve(strict=True) == destination.parent, 'Symlink in staging path')
    trusted(destination.parent, directory=True)
    # Copy from a single open descriptor into a private file before comparing the
    # digest. The deploy account may modify incoming files while we are reading.
    original = os.lstat(archive)
    check(stat.S_ISREG(original.st_mode), 'Input must be a regular archive')
    flags = os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(archive, os.O_RDONLY | flags)
    with os.fdopen(fd, 'rb') as source, tempfile.TemporaryFile(dir=destination.parent) as scratch:
        info = os.fstat(fd)
        check(stat.S_ISREG(info.st_mode) and os.path.samestat(original, info)
              and info.st_size <= LIMIT, 'Invalid archive')
        for _ in range(LIMIT // 1048576 + 1):
            chunk = source.read(1048576)
            if not chunk:
                break
            scratch.write(chunk)
        check(scratch.tell() <= LIMIT, 'Oversized archive')
        scratch.seek(0)
        check(hashlib.file_digest(scratch, 'sha256').hexdigest() == expected, 'Archive checksum mismatch')
        scratch.seek(0)
        with tarfile.open(fileobj=scratch, mode='r:gz') as tar:
            files = {}
            seen = set()
            total = 0
            for item in tar:
                path = PurePosixPath(item.name)
                check(path.parts and not path.is_absolute() and '..' not in path.parts
                      and '\\' not in item.name and path.as_posix() == item.name.rstrip('/'),
                      'Unsafe path')
                check(path.parts[0] in {BACKEND, WEB} or item.name == MANIFEST, 'Unknown root')
                check(path not in seen and len(seen) < 60000, 'Duplicate or excessive archive entries')
                seen.add(path)
                check(not {'.git', '.local', 'node_modules', '.env'}.intersection(path.parts),
                      'Runtime data in archive')
                check(item.isdir() or item.isreg(), 'Refuse non-regular entry')
                check(not item.mode & 0o6022, 'Unsafe archive permissions')
                if item.isdir():
                    continue
                check(item.name not in files and item.size >= 0, 'Repeated or invalid entry')
                total += item.size
                check(total <= LIMIT and len(files) < 50000, 'Oversized release')
                files[item.name] = item
            check(MANIFEST in files, 'Missing manifest')
            receipt = files.pop(MANIFEST)
            check(receipt.size < 16 * 1024 * 1024, 'Invalid manifest size')
            raw = tar.extractfile(receipt).read()
            manifest = json.loads(raw, object_pairs_hook=unique_object)
            check(manifest.get('kind') == 'paired-prebuilt-v2', 'Platform-aware prebuilt release required')
            check(manifest.get('platform') == target, 'Wrong release platform')
            check(manifest['repositories'] == {BACKEND: backend_sha, WEB: web_sha}, 'Wrong SHA pair')
            check(files.keys() == manifest['files'].keys(), 'Manifest inventory mismatch')
            required = {BACKEND + '/scripts/trial.mjs', BACKEND + '/pnpm-lock.yaml',
                        BACKEND + '/scripts/check-release-native.mjs', WEB + '/dist/index.html'}
            for app in ('api-gateway', 'automation-service', 'export-worker', 'finance-service',
                        'identity-service', 'travel-intelligence-service', 'trip-workspace-service'):
                required.add(f'{BACKEND}/apps/{app}/dist/main.js')
            for package in ('common', 'contracts', 'database', 'dss-core'):
                required.add(f'{BACKEND}/packages/{package}/dist/index.js')
            check(required <= files.keys(), 'Missing runtime files')
            check(not destination.is_symlink(), 'Symlink at release destination')
            existing = destination.exists()
            if existing:
                trusted(destination, directory=True)
                trusted(destination / '.prepared')
                trusted(destination / MANIFEST)
                check((destination / '.prepared').read_text().strip() == expected and
                      (destination / MANIFEST).read_bytes() == raw, 'Different or incomplete release')
            else:
                destination.mkdir(mode=0o755)
                (destination / MANIFEST).write_bytes(raw)
            checked_dirs = {destination}
            for name, item in files.items():
                path = destination / name
                if existing:
                    for parent in path.parents:
                        if parent in checked_dirs:
                            break
                        trusted(parent, directory=True)
                        checked_dirs.add(parent)
                    trusted(path)
                else:
                    path.parent.mkdir(exist_ok=True, parents=True)
                    with tar.extractfile(item) as content, path.open('xb') as output:
                        shutil.copyfileobj(content, output)
                    path.chmod(0o755 if item.mode & 0o111 else 0o644)
                with path.open('rb') as stream:
                    check(hashlib.file_digest(stream, 'sha256').hexdigest() == manifest['files'][name],
                          'File checksum mismatch')
            if existing:
                # Caddy serves any file under dist. Reject injected assets before switching.
                for path in (destination / WEB / 'dist').rglob('*'):
                    check(not path.is_symlink() and (path.is_dir() or
                          path.relative_to(destination).as_posix() in files), 'Unexpected Web asset')


if __name__ == '__main__':
    if len(sys.argv) != 7:
        sys.exit('Usage: verify-release.py archive sha256 backend_sha web_sha destination linux/amd64|linux/arm64')
    read_release(*sys.argv[1:5], Path(sys.argv[5]), sys.argv[6])
