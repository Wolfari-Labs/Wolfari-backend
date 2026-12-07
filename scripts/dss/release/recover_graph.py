"""Restore a pinned OSRM graph to a fresh directory. Resume verified files only."""
import argparse
import hashlib
import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def restore(source, target, manifest, revision):
    if digest(manifest) != revision:
        raise ValueError('Graph manifest revision mismatch')
    rows = []
    for line in manifest.read_text(encoding='utf-8').splitlines():
        fingerprint, size, name = line.split(' ', 2)
        if not re.fullmatch(r'[0-9a-f]{64}', fingerprint) or not re.fullmatch(r'vietnam-latest\.osrm\.[\w]+', name):
            raise ValueError('Invalid graph manifest entry')
        rows.append((name, int(size), fingerprint))
    if not rows or len(set(row[0] for row in rows)) != len(rows):
        raise ValueError('Missing or duplicate graph entries')
    source, target = source.resolve(strict=True), target.resolve()
    if source == target or source in target.parents or target in source.parents:
        raise ValueError('Source and recovery directory must be separate')
    marker = target / '.wolfari-graph-recovery'
    if target.exists():
        if marker.is_symlink() or marker.read_text(encoding='utf8').strip() != revision:
            raise ValueError('Unexpected existing target')
    else:
        target.mkdir()
        marker.write_text(revision, encoding='utf8')
    reused = copied = 0
    allowed = {marker.name, *(row[0] for row in rows), *(row[0]+'.partial' for row in rows)}
    if any(p.name not in allowed or not p.is_file() or p.is_symlink() for p in target.iterdir()):
        raise ValueError('Unexpected graph recovery contents')
    for name, size, fingerprint in rows:
        original, dest = source/name, target/name
        if original.is_symlink() or original.stat().st_size != size or digest(original) != fingerprint:
            raise ValueError('Invalid source: '+name)
        if dest.exists():
            if dest.stat().st_size != size or digest(dest) != fingerprint:
                raise ValueError('Existing recovery file differs: '+name)
            reused += 1
            continue
        partial = target/(name+'.partial')
        with original.open('rb') as inp, partial.open('wb') as out:
            shutil.copyfileobj(inp, out, 4*1024*1024)
            out.flush()
            os.fsync(out.fileno())
        if partial.stat().st_size != size or digest(partial) != fingerprint:
            raise ValueError('Recovery hash mismatch: '+name)
        partial.rename(dest)
        copied += 1
    return {'source':str(source),'recovery':str(target),'graph':revision,'files':len(rows),'bytes':sum(row[1] for row in rows),'copied':copied,'reused':reused}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ['source','target','manifest']:
        parser.add_argument('--'+arg, required=True, type=Path)
    parser.add_argument('--revision', required=True)
    args = parser.parse_args()
    start=datetime.now(timezone.utc).isoformat()
    result=restore(args.source,args.target,args.manifest,args.revision)
    print(json.dumps(dict(start=start,end=datetime.now(timezone.utc).isoformat(),**result)))
