"""Restore only the named Wolfari POI input artifacts from the archived worktrees."""
import argparse
import hashlib
import json
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def unpack(archive, member, target, digest=None):
    if target.exists():
        if digest and sha(target) == digest:
            return
        with archive.open(member) as source:
            if hashlib.file_digest(source, "sha256").hexdigest() == sha(target):
                return
        raise ValueError(f"Conflicting existing input {target.name}")
    with archive.open(member) as source, tempfile.NamedTemporaryFile(
        dir=target.parent, delete=False, suffix=".partial"
    ) as dest:
        tmp = Path(dest.name)
        shutil.copyfileobj(source, dest)
    try:
        if digest and sha(tmp) != digest:
            raise ValueError(f"Checksum mismatch in {member}")
        if tmp.stat().st_size != archive.getinfo(member).file_size:
            raise ValueError(f"Truncated archive entry {member}")
        tmp.rename(target)
    finally:
        tmp.unlink(missing_ok=True)


def restore(backups, target):
    target.mkdir(parents=True, exist_ok=True)
    base = ".local/poi/overture/build-2026-10-21.0/"
    with ZipFile(backups / "Wolfari-backend-ov.zip") as z:
        manifest = json.loads(z.read(base + "manifest.json"))
        golden = PurePosixPath(manifest["golden"]["file"]).name
        entries = [(base + "manifest.json", None),
                   (base + "pois.parquet", manifest["outputs"]["pois"]["sha256"]),
                   (base + "golden-sources.parquet", None), (base + "golden-provinces.parquet", None),
                   (".local/poi/overture/" + golden, manifest["golden"]["sha256"]),
                   (".local/poi/provinces/src/COMMIT", None)]
        for polygon in manifest["provinces"]["files"]:
            name = polygon["file"]
            if PurePosixPath(name).name != name or not name.endswith(".geojson"):
                raise ValueError("Invalid polygon entry")
            entries.append((".local/poi/provinces/src/" + name, polygon["sha256"]))
        for member, digest in entries:
            unpack(z, member, target / PurePosixPath(member).name, digest)
    with ZipFile(backups / "Wolfari-backend-demo-2.zip") as z:
        name = "vietnam-261121.osm.pbf"
        unpack(z, ".local/poi/images/" + name, target / name,
               "7c1eb2a9d37ba3bce4220c69da59f2c0affff12350168da8a86a02b80edb1ee2")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup_directory", type=Path)
    parser.add_argument("output_directory", type=Path)
    args = parser.parse_args()
    restore(args.backup_directory, args.output_directory)
