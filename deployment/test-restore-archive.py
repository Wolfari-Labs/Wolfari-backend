"""Exercise only restore.sh's Python archive step. No age, Docker, or system units."""

import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


class RestoreArchive(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = Path(__file__).with_name("restore.sh").read_text(encoding="utf-8")
        # Extract the real parser, never execute the surrounding host operations.
        _, block = script.split("""python3 - "$scratch" "$project" <<'PY'\n""")
        cls.parser, _ = block.split("\nPY\n", 1)

    def rehearse(self, *, project="wolfari-production", marker=None, omit=None,
                 extra=None, error=None):
        with tempfile.TemporaryDirectory() as root:
            scratch = Path(root) / "scratch"
            scratch.mkdir()
            outside = Path(root) / "outside"
            contents = {
                "config/trial-instance.json": json.dumps(marker or {
                    "project": project, "profile": "single-host-production",
                }).encode(),
                "config/backup-manifest.json": b'{"release":"fixture"}',
                "postgres/sample": b"fake database",
                "rabbitmq/sample": b"fake queue",
                "minio/sample": b"fake object",
            }
            if omit:
                del contents[omit]
            with tarfile.open(scratch / "backup.tar", "w") as archive:
                for name, data in contents.items():
                    member = tarfile.TarInfo(name)
                    member.size = len(data)
                    archive.addfile(member, io.BytesIO(data))
                if extra:
                    name, kind = extra
                    member = tarfile.TarInfo(name or outside.as_posix())
                    member.type = kind
                    if member.islnk() or member.issym():
                        member.linkname = "postgres/sample"
                    archive.addfile(member)
            result = subprocess.run(
                [sys.executable, "-I", "-B", "-", str(scratch), project],
                input=self.parser, cwd=root, capture_output=True, text=True, timeout=15,
            )
            self.assertFalse(outside.exists())
            if error:
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(error, result.stderr)
            else:
                self.assertEqual(result.returncode, 0, result.stderr)
                for name, data in contents.items():
                    self.assertEqual((scratch / "data" / name).read_bytes(), data)

    def test_production(self):
        self.rehearse()

    def test_trial(self):
        self.rehearse(project="wolfari-trial", marker={
            "project": "wolfari-trial", "profile": "single-host-trial",
        })

    def test_wrong_project_or_profile(self):
        for project, profile in [("wolfari-trial", "single-host-production"),
                                 ("wolfari-production", "single-host-trial")]:
            with self.subTest(project=project, profile=profile):
                self.rehearse(marker={"project": project, "profile": profile},
                               error="Wrong project or deployment profile")

    def test_missing_manifest_or_volume(self):
        for name in ["config/backup-manifest.json", "postgres/sample",
                     "rabbitmq/sample", "minio/sample"]:
            with self.subTest(omit=name):
                self.rehearse(omit=name, error="Incomplete backup")

    def test_disallowed_paths(self):
        for name in ["postgres/../../../outside", "", "unknown/sample"]:
            with self.subTest(path=name or "absolute"):
                self.rehearse(extra=(name, tarfile.REGTYPE), error="Unsafe archive path")

    def test_non_regular_files(self):
        for kind in [tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.CHRTYPE, tarfile.FIFOTYPE]:
            with self.subTest(kind=kind):
                self.rehearse(extra=("minio/extra", kind), error="Links/devices")


if __name__ == "__main__":
    unittest.main()
