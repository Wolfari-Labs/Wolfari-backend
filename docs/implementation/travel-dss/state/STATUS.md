# Travel DSS status

| Field | Value |
|---|---|
| pack_version | 1.0 |
| execution_initialized | true |
| checkpoint_id | CP-20261205T101729Z-06 |
| checkpoint_path | state/checkpoints/CP-20261205T101729Z-06.md |
| checkpoint_sha256 | 33b4afe4052aedd18cd4e49c2b28f55cf9c9a1915a79f328d5011d930b6f4271 |
| integrator | Codex root |
| writer_claim_token | e2d83892c460488e97dbc674a597abd6 |
| actual_head | df7b3e4b74fc2f33795719923f823ccff8a882be |
| phase_current | P1 IN_PROGRESS |
| task_current | P1-10 final strict comparison and regression |
| branch_worktree | integration/travel-dss, Wolfari-backend |
| durability_status | LOCAL_ONLY |
| release_state | NOT_PREPARED |
| production_authorization | NONE |

| Phase | Gate | Approval | revalidation_required | dependency_ready |
|---|---|---|---|---|
| P1 | G1 NOT_RUN (final verdict pending) | NONE | false (no accepted package) | false |
| P2 | G2 NOT_RUN | NONE | false | false |
| P3 | G3 NOT_RUN | NONE | false | false |

Collect full read-only strict JSON and exact-candidate db/trip receipts. Verify active pointer, snapshot status and report hashes. Integrate evidence-only report, finish review and publish final checkpoint. P2 requires approval.
