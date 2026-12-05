# P1-05 / P1-08 pinned Travel catalog lookup

Owner route worker, task/dss-route at a79055f5f310c653e93496f7b9756566d55f30ad. Inputs are the integrator's dss-core and Travel V007 schema. Worker owns new dss-catalog sources, checks and this evidence. Integrator owns schema, Places, Trip and RPC registration. LOCAL_ONLY.

P1-CATALOG-01 intent: load the 34 verified GeoJSON files once from the data artifact directory. Query six real catalog rows from the immutable run-04 parquet, then insert them into PostgreSQL session-local temporary tables masking the two production table names in an isolated travel_db transaction. Assert all six codes using both exact identity and point in polygon, with an occurrence override moved to a different city. Rollback transaction on completion or error. A lost connection drops temporary tables; no durable rows or Plan writes.

P2 calls DssBoundaryIndex.load(directory) once, passes the index to pinDssCatalog(travelDatabase, index) once per preview, and passes every input occurrence to the returned resolve method. Active snapshot ID stays fixed for the whole preview. Explicit snapshot IDs permit isolated validation of a complete inactive candidate. Null active snapshots fall back to saved facts/boundaries. Missing access or pruned pins propagate an error. DSS_ROUTE registration is separate.

A valid, current, sourced stored region precedes identity lookup. Input occurrences with user or legacy coordinates use their protected coordinates instead of borrowing a catalog POI's region. The resolved region and lookup source are separate from the saved Trip fields. Adjacencies, overlaps, holes and outside points yield unknown for ambiguous runtime point assignment. Source-assigned regions, including documented coastal assignments, can still be used by exact identity. The boundary index validates the revision and SHA-256 of all 34 unmodified files and the geometry types, rings and coordinates before use.

Reversal is code rollback. No shared state or production changes. The independent polygon fixture uses 34 clearly synthetic files. It covers a hole, overlapping polygons, boundary edges, revision/content mismatch and protected fields. Full-catalog disposition/gate evidence is owned by the intake team.

## Results on 2026-12-05

P1-CATALOG-01 passed at worker parent a79055f. Input list in .local/dss/artifacts/route/catalog-inputs.sha256 hashes all 34 GeoJSON files, COMMIT, actual run-04 catalog.parquet, src, core dist, Vitest config and tool executables. SHA-256 before and after a1025095c8a715a59d177cda9b022e443f43d417f986d0a08e6b0b90c0f76582. Archive dataset revision 6a04287359b8203b162b708c176df7ee30e4935c2b5c2ebc9db2ca5684071296. Boundary source revision 8b78ba5118715e1fa81769286724db79346abf52, payload manifest hash 4229a6dabbf9a2ca943cbff12f57dec9ad8d1882301d8af2c33845d8346757da.

| Check | Result |
|---|---|
| Strict TypeScript and ESLint for dss-catalog*.ts | PASS, exit 0 |
| Vitest apps/travel-intelligence-service/src/dss-catalog.test.ts | PASS, 5/5 |
| Concurrent loads of the same real directory | PASS, same immutable boundary instance |
| Pinned DB lookup and point-in-polygon | PASS for 01, 22, 31, 46, 48 and 79; one real Overture point per region |
| Move user coordinates for an existing Hà Nội identity into Hồ Chí Minh | PASS, resolves 79 and preserves USER_OVERRIDE |
| Mutation receipt | Transaction rolled back, client closed. Provider snapshots and Plans unaffected |

The small [result](P1-08-catalog-result.json) has SHA-256 14b011d5aa1323395d63c3d037c24e0d742db0f0ec8fa760ca0ba147359f99e2. Reproduce with the isolated environment and the pinned artifacts:

```text
corepack pnpm exec vitest run apps/travel-intelligence-service/src/dss-catalog.test.ts
corepack pnpm exec tsx docs/implementation/travel-dss/evidence/P1-08-catalog-smoke.mts <isolated-travel-env> <34-province-dir> <run-04-catalog.parquet>
```

The run uses the V007 PG schema and session-local tables containing six representative real records. Strict candidate validation and full-snapshot loading are separate P1-06/10 checks. The shared configured loader loadConfiguredDssBoundary(directory) can be used by Places and the DSS resolver. Empty configuration returns null. Revision/hash failures reject the load and permit retry after artifact repair.