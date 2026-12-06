# Travel DSS status

| Field | Value |
|---|---|
| pack_version | 1.0 |
| execution_initialized | true |
| checkpoint_id | CP-20261206T011806Z-31 |
| checkpoint_path | state/checkpoints/CP-20261206T011806Z-31.md |
| checkpoint_sha256 | fb57025fd16af9fc621e264838c4a6698261fb32843a68d13da493c4f5b618be |
| integrator | Codex root |
| writer_claim_token | ec67d676dd854ee399dfc338b3937c96 |
| actual_head | eba6873c9a346efd55eb24563562278710b834fb |
| phase_current | P3 IN_PROGRESS |
| task_current | P3-10 inventory correction and final CI; P3-06 file-build capacity |
| branch_worktree | integration/travel-dss-p2-p3, Wolfari-backend-dss-p2-p3 |
| durability_status | REMOTE_VERIFIED Git eba6873; LOCAL_ONLY clone, graph, intake, build and raw logs |
| release_state | NOT_PREPARED |
| production_authorization | NONE |

| Phase | Gate | Approval | revalidation_required | dependency_ready |
|---|---|---|---|---|
| P1 | G1 PASS | P1 merge confirmed (PR #40) | false | true (technical inputs) |
| P2 | G2 PASS | ACCEPTED APR-G2-20261206 on c85c841 | false | true |
| P3 | G3 FAIL | execution authorized; release pending | true | runtime/graph measured; final CI and constraints pending |

Release snapshot eba6873. Fresh build (1186 files) dist 243e4c6c and source 7ec78776 reproduced byte-for-byte in independent checkout. Actual 6/6 region Apply, verifier, load, Trip and PG tests passed. Both REST checks found one old digest of recommendation-proxy.ts with all 167 endpoint definitions identical. CI 47591498255 failed both contract legs and an invitation test at Docker restart. Launcher rerun and restored OSRM collided with limited host memory; rerun affected steps sequentially after fixture stop.
