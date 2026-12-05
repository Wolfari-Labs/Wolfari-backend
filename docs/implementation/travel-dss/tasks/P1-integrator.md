# Integration task cards

Base 06c3248104b46c04bc411cb039a0d062f19051b0, integration/travel-dss, LOCAL_ONLY. The baseline master commit and this commit both resolve to tree abde96ea444c35399c15045b54f0f3fd95337251. Integrator reviews implementation against the phase acceptance table and records worker integration in shared state.

| Task | Owner and paths | Input and acceptance | Reversal |
|---|---|---|---|
| P1-01 | Integrator, scripts/dss/checkpoint.py and shared state | Pack checksums, inventory, cross-worktree OS lock, stale writer and expected parent checks | Resume from verified pointer |
| P1-02 | Integrator, packages/dss-core, service dependencies, design | Master 1.0, versioned domain, duration, reasons, transport compatibility, no declared runtime endpoints | Revert task commit locally |
| P1-03 | Integrator, Trip and Travel migrations, database readiness/checksums | Upgrade populated isolated PostgreSQL and verify existing rows | Previous compatible code on additive schema |
| P1-04 / P1-05 | Data worker task/dss-data, scripts/poi/dss-*; integrator owns runtime region resolver | Full raw/PBF disposition, source attribution, job resume, conservative parser and preserved facts | Retain previous inactive files and base |
| P1-06 | Integrator, scripts/poi composite, strict gate and activation | Null-region and source/media preservation, stale baseline rejection, isolated rollback | Explicit rollback with current pointer guard |
| P1-07 | Route worker task/dss-route, Travel adapter and provider capability report | Correct mode, directed table, legs, bounded acquisition, real graph smoke | Disable DSS adapter |
| P1-08 | Integrator, Places/Trip/common, protobuf, Gateway | Facts and identity survive selection and trusted Trip snapshot, old Plan preserved | Previous compatible code |
| P1-09 | Verifier task/dss-verification, scripts/dss/verification | Independent positive and missing-data fixtures for six areas, regression | Revert tests only |
| P1-10 | Integrator, integration evidence and handoff | Full inactive artifact, all technical gates on pinned input | Retain previous snapshot, no target activation |

Workers start from ac3d566. Branch-local commits require staged review, actual tests and integrator acceptance. Only the integrator writes shared state. Execution details and artifact hashes belong in task evidence.
