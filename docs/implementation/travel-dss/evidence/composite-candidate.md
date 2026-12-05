# P1-06 · Full composite candidate, 2026-12-05

PG-P1-001 contains complete inactive candidate bd86c923-b63b-4d2f-89f8-7d350a05b483, version dss-6a04287359b8-v1, based on active isolated snapshot fa5b7850-cfcc-4c55-b3c0-1fa5ef8c8a14. Mutation receipts reached preserved=true, catalog=752011 and dispositions=2383635. Two closures of the writer during the disposition stage left committed row offsets 1,124,352 and 2,146,304. Inspection found the same input fingerprints, no active owning session and status loading. Each subsequent run continued from its committed offset. The complete receipt was verified in SQL before starting the read-only checks. There was no production activation.

## Independent SQL audit

On the integration checkout, node scripts/dss/verification/composite-report.mjs --env .local/dss/pg17/travel.env --version dss-6a04287359b8-v1 --output .local/dss/artifacts/composite/audit.json checks the loaded PG rows in a repeatable-read read-only transaction. The worker invoked the script via .local/dss/check/scripts/dss/verification/composite-report.mjs before integration. Script 8827179ce3604777d4d56239bfff5ef588e4a67a775e812807cf45697c026449, worker poi-db 98fe71f7dc67107e33c2055f297af6e860be3b150e8e7418f72084248fc14c87 and core JS b5c9c3323d781e233dcb375e562b5981fd7df4a4bacb4f948756862979d1c946 matched before and after. Node 24.19.0, PostgreSQL 17. Worker evidence, LOCAL_ONLY.

| Code | In-scope POIs | SOURCE_SUPPORTED access hours | Pileup | Hidden |
|---|---:|---:|---:|---:|
| 01 | 247807 | 1381 | 6118 | 0 |
| 22 | 19753 | 38 | 127 | 0 |
| 31 | 43325 | 122 | 373 | 0 |
| 46 | 20166 | 245 | 52 | 1 |
| 48 | 75109 | 767 | 334 | 0 |
| 79 | 345851 | 1755 | 2951 | 3 |

1,259,064 total candidate POIs include 507,053 preserved from other regions and 752,011 in the six refreshed codes. All 711,579 prior in-scope canonical keys remain, with 40,432 new keys and zero retired. The source disposition denominator is 2,383,635 including all 2,288,379 Overture records, 95,207 eligible OSM input records and 49 Golden records. Every accepted/merged source joined its exact source and source_id. Region mismatches were zero. The real reconstructed base had zero null-region rows and zero media objects. The isolated SQL regression in composite.test.mjs separately verifies a nonempty null-region set and persistent image identifiers.

Preserved semantic SHA256 from the base and complete candidate is 0cc0cbb2ac21c255900114225155eccf4e76b802d929ead0011777ecb3303999. The release file manifest for this DB snapshot is 631e6251a7625d84a7a376cfa54033b5c4a4714234ca276a0f04c8dca0099a6a in .local/dss/artifacts/data/run-04. The audit JSON is 3,733 bytes with SHA256 e1f6e2c3ed8bf44b0f3d0b64c7ab308ddb37f568f2f02e318919fed2b3ea2e70. Offline intake lineage is recorded in the run-04 manifest. Restore the DB from the pinned inputs and the baseline recipe in composite-baseline.md. These UUIDs are receipts for this local instance.

## Selection size

A read-only scan using the actual production catalogSnapshot and signPlaceSelection functions checked all scoped rows. The request identity used 36-character UUIDs and a 13-digit expiry. No secret or signed payload was logged. The maximum was 3,995 characters, with zero exceeding the 16,000-character reader limit. Largest normalized raw hours field was 60 UTF-8 bytes and largest planning_facts JSON was 2,558 bytes. The separate file-stage scan found a 131-byte maximum raw field_evidence value across all 40,477 records. Previously a run during a rebuild yielded 4,024 characters and failed its end fingerprint; that run is excluded from acceptance. The corrected run used immutable copies of poi-catalog.js (91db9eab87511c555e0bc05ec0469d53653445fb335fc7313043b296803f7fe3), dss-search.js (1d4f12a310ebde8f765ac82a2c0a79a4cb4e77e824ce5515126a177423a256b5) and place-selection.js (06bdd4ee1c7f5eaac88cde3d924a158a9ba8385b79e2e3eb46282409f0a2b2cb). The measured sizes apply to these revisions. From a built checkout run node scripts/dss/verification/selection-size.mjs --env .local/dss/pg17/travel.env --version dss-6a04287359b8-v1 --output <new-report-path>.

The final size script SHA256 7b1e97699fb3c6b33cc8acfa29def09212330ece830ddf5cb6078888c2e0f982 and pinned executable inputs matched before and after. The report .local/dss/artifacts/composite/token-final.json is 194 bytes, SHA256 65ac59ccf2a5daa1433ea8134888edbd55bb45fb13dfc53590b39c8a3a3118a9.
