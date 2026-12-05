"""Publish an integrator-prepared Travel DSS checkpoint under a host-local OS lock."""
import argparse
import contextlib
import hashlib
import json
import os
import re
import socket
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path


@contextlib.contextmanager
def writer(common):
    # The inode persists. Process death releases the OS lock, including on Windows.
    lock = (common / "travel-dss.writer").open("a+b")
    try:
        lock.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        token = uuid.uuid4().hex
        claim = common / "travel-dss.owner.json"
        previous = json.loads(claim.read_text()) if claim.exists() else None
        owner = dict(token=token, pid=os.getpid(), host=socket.gethostname(),
                     acquired=datetime.now(timezone.utc).isoformat())
        claim.write_text(json.dumps(owner))
        try:
            yield token, claim, previous
        finally:
            if json.loads(claim.read_text())["token"] == token:
                claim.unlink()
    finally:
        lock.close()


def write_atomic(path, body):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(body.encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            tmp.unlink()
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def read_parent(state):
    status = (state / "STATUS.md").read_text(encoding="utf-8")
    return re.search(r"^\| checkpoint_id \| ([^ |]+) \|$", status, re.M)[1]


def publish(state, common, packet):
    identifier, parent = packet["id"], packet["parent"]
    if not re.fullmatch(r"CP-\d{8}T\d{6}Z-\d+", identifier):
        raise ValueError("Invalid checkpoint ID")
    with writer(common) as (token, claim, previous):
        def guard():
            if read_parent(state) != parent or json.loads(claim.read_text())["token"] != token:
                raise ValueError("Checkpoint parent or writer changed")
        guard()
        status = packet["status"]
        for marker in ("| checkpoint_id | " + identifier + " |", "{sha256}", "{token}"):
            if marker not in status:
                raise ValueError("Missing status marker: " + marker)
        checkpoint = state / "checkpoints" / (identifier + ".md")
        if checkpoint.exists():
            raise FileExistsError("Reconcile existing checkpoint before retry")
        body = packet["checkpoint"]
        if previous:
            body += "\nRecovered OS-released writer lease on this host: " + json.dumps(previous) + "\n"
        projections = packet["projections"]
        allowed = {"TASK_BOARD", "HANDOFF", "EVIDENCE_INDEX", "RUN_LOG", "DECISIONS", "APPROVALS"}
        if set(projections) != allowed or any(identifier not in v for v in projections.values()):
            raise ValueError("Incomplete checkpoint projections")
        write_atomic(checkpoint, body)
        for name, value in projections.items():
            write_atomic(state / (name + ".md"), value)
        guard()
        digest = hashlib.sha256(checkpoint.read_bytes()).hexdigest()
        write_atomic(state / "STATUS.md", status.replace("{sha256}", digest).replace("{token}", token))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet", type=Path)
    args = parser.parse_args()
    common = Path(subprocess.check_output(
        ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], text=True).strip())
    root = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip())
    publish(root / "docs/implementation/travel-dss/state", common,
            json.loads(args.packet.read_text(encoding="utf-8-sig")))
