"""Exercise the real checkpoint writer using two processes and an isolated common dir."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(os.environ.get("DSS_CHECKPOINT_SOURCE", Path(__file__).parents[1] / "checkpoint.py"))
NEXT = "CP-20261205T010203Z-01"

def packet(parent="NONE"):
    return {
        "id": NEXT, "parent": parent, "checkpoint": "Snapshot " + NEXT,
        "status": "| checkpoint_id | " + NEXT + " |\n{sha256}\n{token}\n",
        "projections": {k: NEXT for k in ("TASK_BOARD", "HANDOFF", "EVIDENCE_INDEX",
                                           "RUN_LOG", "DECISIONS", "APPROVALS")},
    }


class WriterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.common = Path(self.temp.name)
        path = self.common / "checkpoint.py"
        shutil.copyfile(SOURCE, path)
        spec = importlib.util.spec_from_file_location("tested_checkpoint", path)
        self.writer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.writer)
        self.state = self.common / "state"
        (self.state / "checkpoints").mkdir(parents=True)
        self.status = self.state / "STATUS.md"
        self.initial = "| checkpoint_id | NONE |\n"
        self.status.write_text(self.initial)
        self.lease = self.common / "travel-dss.owner.json"

    def test_live_owner_exclusive_crash_recovered_after_exit(self):
        code = ("from checkpoint import writer; from pathlib import Path; import sys\n"
                "with writer(Path('.')) as (token, claim, prev):\n"
                " print(token,flush=True); sys.stdin.readline()\n")
        with subprocess.Popen([sys.executable, "-B", "-c", code], cwd=self.common, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as incumbent:
            try:
                token = incumbent.stdout.readline().strip()
                self.assertEqual(token, json.loads(self.lease.read_text())["token"])
                self.assertEqual(incumbent.pid, json.loads(self.lease.read_text())["pid"])
                with self.assertRaises(OSError):
                    self.writer.publish(self.state, self.common, packet())
                self.assertEqual(self.status.read_text(), self.initial)
                self.assertEqual(json.loads(self.lease.read_text())["token"], token)
            finally:
                incumbent.kill()
                incumbent.wait(timeout=10)
        self.writer.publish(self.state, self.common, packet())
        stored = (self.state / "checkpoints" / (NEXT + ".md")).read_bytes()
        self.assertIn(token, stored.decode())
        self.assertIn(hashlib.sha256(stored).hexdigest(), self.status.read_text())
        self.assertFalse(self.lease.exists())

    def test_stale_expected_parent_cannot_change_state(self):
        with self.assertRaisesRegex(ValueError, "parent"):
            self.writer.publish(self.state, self.common, packet(parent="OLDER"))
        self.assertEqual(self.status.read_text(), self.initial)
        self.assertFalse(any((self.state / "checkpoints").iterdir()))

    def test_second_guard_protects_status_marker(self):
        original = self.writer.write_atomic

        def replace_with_fault(path, body):
            original(path, body)
            if path.name == "APPROVALS.md":
                owner = json.loads(self.lease.read_text())
                owner["token"] = "different-owner"
                self.lease.write_text(json.dumps(owner))

        self.writer.write_atomic = replace_with_fault
        with self.assertRaisesRegex(ValueError, "writer changed"):
            self.writer.publish(self.state, self.common, packet())
        self.assertEqual(self.status.read_text(), self.initial)
        self.assertTrue((self.state / "checkpoints" / (NEXT + ".md")).exists())
        self.assertEqual(json.loads(self.lease.read_text())["token"], "different-owner")


if __name__ == "__main__":
    unittest.main()
