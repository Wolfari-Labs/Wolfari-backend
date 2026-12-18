#!/usr/bin/env python3
"""Verify an approved archive before exposing any release files. No package execution."""
import hashlib
import json
import os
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


def read_release(archive, expected, backend_sha, web_sha, destination):
    # Copy from a single open descriptor into a private file before comparing the
    # digest. The deploy account may modify incoming files while we are reading.
    original = os.lstat(archive)
    check(stat.S_ISREG(original.st_mode), 'Input must be a regular archive')
    # Windows supports offline package verification only. The VPS launcher requires Linux.
    flags = os.O_BINARY if os.name == 'nt' else os.O_NOFOLLOW | os.O_NONBLOCK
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
            total = 0
            for item in tar:
                path = PurePosixPath(item.name)
                check(path.parts and not path.is_absolute() and '..' not in path.parts
                      and '\\' not in item.name and path.as_posix() == item.name.rstrip('/'),
                      'Unsafe path')
                check(path.parts[0] in {BACKEND, WEB} or item.name == MANIFEST, 'Unknown root')
                check(item.isdir() or item.isreg(), 'Refuse non-regular entry')
                if item.isdir():
                    continue
                check(item.name not in files and item.size >= 0, 'Repeated or invalid entry')
                total += item.size
                check(total <= LIMIT and len(files) < 50000, 'Oversized release')
                files[item.name] = item
            receipt = files.pop(MANIFEST)
            check(receipt.size < 16 * 1024 * 1024, 'Invalid manifest size')
            raw = tar.extractfile(receipt).read()
            manifest = json.loads(raw)
            check(manifest['kind'] == 'paired-prebuilt-v1', 'Prebuilt release required')
            check(manifest['repositories'] == {BACKEND: backend_sha, WEB: web_sha}, 'Wrong SHA pair')
            check(files.keys() == manifest['files'].keys(), 'Manifest inventory mismatch')
            check({BACKEND + '/scripts/trial.mjs', BACKEND + '/pnpm-lock.yaml',
                   BACKEND + '/apps/api-gateway/dist/main.js', WEB + '/dist/index.html'}
                  <= files.keys(), 'Missing runtime files')
            existing = destination.exists()
            if existing:
                check(not destination.is_symlink() and
                      (destination / '.prepared').read_text().strip() == expected and
                      (destination / MANIFEST).read_bytes() == raw, 'Different or incomplete release')
            else:
                destination.mkdir(mode=0o755)
                (destination / MANIFEST).write_bytes(raw)
            for name, item in files.items():
                path = destination / name
                if existing:
                    check(not path.is_symlink() and path.is_file(), 'Changed release type')
                else:
                    path.parent.mkdir(exist_ok=True, parents=True)
                    with tar.extractfile(item) as content, path.open('xb') as target:
                        shutil.copyfileobj(content, target)
                    path.chmod(0o755 if item.mode & 0o111 else 0o644)
                with path.open('rb') as stream:
                    check(hashlib.file_digest(stream, 'sha256').hexdigest() == manifest['files'][name],
                          'File checksum mismatch')


if __name__ == '__main__':
    if len(sys.argv) != 6:
        sys.exit('Usage: verify-release.py archive sha256 backend_sha web_sha destination')
    read_release(*sys.argv[1:5], Path(sys.argv[5]))
