# Travel DSS status

| Field | Value |
|---|---|
| pack_version | 1.0 |
| execution_initialized | true |
| checkpoint_id | CP-20261206T010753Z-30 |
| checkpoint_path | state/checkpoints/CP-20261206T010753Z-30.md |
| checkpoint_sha256 | 923c12b3a3218f1e8f5ebfb3f96f2b1a931d23a4cb57f7d13777768b2505f897 |
| integrator | Codex root |
| writer_claim_token | 06f2d34a40f34416a0df36b8381c1f1f |
| actual_head | e8dc7670def31e3b3c44281841a80ded42db3b60 |
| phase_current | P3 IN_PROGRESS |
| task_current | P3-10/11 freeze integrated candidate, CI and final receipts |
| branch_worktree | integration/travel-dss-p2-p3, Wolfari-backend-dss-p2-p3 |
| durability_status | REMOTE_VERIFIED (Git 38fdf4f); LOCAL_ONLY (P3 work, datasets, graph, DB and raw logs) |
| release_state | NOT_PREPARED |
| production_authorization | NONE |

| Phase | Gate | Approval | revalidation_required | dependency_ready |
|---|---|---|---|---|
| P1 | G1 PASS | P1 merge confirmed (PR #40) | false | true (technical inputs) |
| P2 | G2 PASS | ACCEPTED APR-G2-20261206 on c85c841 | false | true |
| P3 | G3 NOT_RUN | execution authorized; release pending | true | strict/data, six-region and recovered graph available; final regression and CI pending |


Phase 3 authorized by attachments 5d1a515e and 66bf3d4d. Local and remote branch 38fdf4f; main 2231034; eight P2 commits after baseline a6928a6. Previous checkpoint and G2 report/receipt hashes verified. G3 NOT_RUN.

P3-01 complete. Source reconciliation found zero discrepancies across 2,383,635 dispositions and 752,011 canonical POIs. Isolated 38fdf4f baseline build, PostgreSQL DSS (16 groups) and db:test passed. dev:test timed out waiting for liveness. [Baseline results](../evidence/P3-baseline.md).

Milestone 620375033cd5e02ebc504fe5385e650b883a6e72 confirmed on remote. Baseline 38fdf4f CI run 47566265421 succeeded. Local dev:test reproduced DEV_START_TIMEOUT during compilation. Split build/fork and seven liveness checks; rerun isolated. Release/acceptance/load/ops source being assembled.

Resume authorization 17cd471a matches initial task SHA256 byte for byte. CP28 hash verified. Milestone 6203750 confirmed on remote. Database strict/CAS exit 0; private clone active bd86c923. Baseline Plan DB unchanged. Actual outside-scope 507053 POIs and 507869 links both match semantic digest 0cc0cbb2ac21c255900114225155eccf4e76b802d929ead0011777ecb3303999. Null-region counts 0/0. Launcher repair replay exit 0 on the isolated baseline.

Six-region actual acceptance passed on isolated activated clone with 2/2 conditional scheduled per region and APPLIED receipts/readbacks. First Hanoi cold DB query timed out; preserve failure and subsequent identical successful search. Real OSRM legs (seconds) 01 159, 22 116.1, 31 203.1, 46 73.6, 48 101.2, 79 117. E8dc767 milestone remote verified. Full G3 release decision pending.
