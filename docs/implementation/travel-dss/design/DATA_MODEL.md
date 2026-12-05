# Planning fact model v1

Base tree abde96ea444c35399c15045b54f0f3fd95337251, MASTER_STRATEGY §§5–10. Domain boundary is packages/dss-core/src/facts.ts. Trip owns selected snapshots, activities, recommendation receipts and validation snapshots. Travel owns catalog revisions, evidence, intake dispositions, jobs and graph evidence.

| Field | Source and validation |
|---|---|
| canonical_key, catalog_revision | Stable identity plus pinned revision. Ambiguous merge/split retains the saved identity. |
| coordinates | Latitude/longitude, quality and pileup. Missing/invalid source rows enter quarantine. A provider pin can be used with its quality. |
| region | Two-character code and exact boundary revision. Resolve via current sourced region, pinned identity, then point-in-polygon. |
| hours | Raw text, purpose, timezone, weekly windows, dated exceptions, parser version and field evidence. Unknown or parse failure leaves the constraint unchecked. |
| duration_minutes | Positive sourced value. Explicit override wins for flexible visits. Timed intervals keep their duration by default. Policy estimates carry dss-duration-v1. |
| field envelope | value, origin, status, evidence and stale. Fetched time, license, source record and revision travel with the field. |

For example a source-supported access window may be stale. Failed refresh preserves the last usable value and its timestamp. A legacy selected location may have an address and coordinates but no reliable provenance. Retain those values with LEGACY_UNVERIFIED; a matching provider ID alone gives no authority to replace them. Catalog refresh writes only Travel state. See SQL migrations and execution evidence for actual schema installation.
