# P1-07 route adapter and provider smoke

Owner route worker, branch task/dss-route, base ac3d5664035a33aa5575cdb15244173931e33a96. Integrator controls P1-02 and integration. LOCAL_ONLY.

| Milestone | Inputs and expected output | Checks |
|---|---|---|
| P1-01 inventory | Read existing Vietnam graph, image and profile metadata, fingerprint all 26 files | Hash graph before and after provider smoke, keep graph mount read-only |
| P1-07 implementation | Master 1.0 §12, injected DSS_ROUTE_POLICY, Travel-owned OSRM adapter and provider_cache | Directed/null/zero, quality, snap, graph namespace, stale, sparse legs, deadline and cancellation fixtures |
| P1-07 provider evidence | Isolated container wolfari-dss-osrm-p107, loopback ephemeral port, image sha256:855614a38f464b0558a2ad6eaa7cb8c139f39887da9b38b485ce453c6e6e6124, national MLD graph | Run adapter on two Overture locations per area, record source IDs, distances, durations and snaps. Stop and remove only the task container. |

Owned paths are new Travel dss-route files, provider capability design and task-specific evidence. Existing GetRoute is a compatibility boundary. Cache keys include graph, profile revision, mode, exact coordinates and access options. Preserve occurrence mapping in the caller. Mock/provider fixture results stay separate from the six-area self-host exercise. No writes to user Plans, current DBs or graphs.

Intent P1-07-DRIVE-01: inspect docker ps/filter before starting. Launch using local image ID (--pull never), mount existing graph read-only, bind 127.0.0.1 only; inspect named container and port on resume before retry. Capture immutable graph manifest in local artifact storage; rerun smoke only if source/provider differs or no completed receipt exists. Reverse with docker stop wolfari-dss-osrm-p107 then docker rm wolfari-dss-osrm-p107 after verifying container ID.

Commands and results will be recorded in P1-07 evidence. Acceptance remains pending integration and G1 review.
Implementation SHA 7d066a19d8e91bd2f6fa0bc0ad6e1e891edafdca. Result and commands in [provider report](P1-07-provider.md). Worker tests complete, integration pending.
