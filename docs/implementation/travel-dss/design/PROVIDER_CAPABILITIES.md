# DSS route provider v1

Source base ac3d566. Policy master §12 and DSS_ROUTE_POLICY v1. Travel owns provider IO and the cache. The entry point for P2 is createDssRouteAdapter(config, database, DSS_ROUTE_POLICY) in apps/travel-intelligence-service/src/dss-route-config.ts. The factory reads the same Travel service configuration and database connection used by its other providers. P1 adds an internal capability. Registration of the DS02/DS04 RPC handlers belongs to P2.

| Input | Meaning |
|---|---|
| mode | Explicit DRIVING, WALKING or CYCLING |
| deadlineMs, signal | Absolute Unix epoch milliseconds and optional parent AbortSignal. Earlier of remaining parent budget and four seconds wins across all batches, cache IO and a NoSegment retry |
| nodes | Numeric longitude/latitude, quality, optional entranceId, approach curb/unrestricted. Null/invalid/suspect inputs keep their positions with reason codes |
| profile config | Per-mode self-host URL (OSRM_URL, OSRM_WALKING_URL, OSRM_CYCLING_URL) plus OSRM_<MODE>_GRAPH_REVISION and OSRM_<MODE>_PROFILE_REVISION. Record actual binary graph build identity and extracted profile for each mode |
| matrix(nodes, request) | Ordered square array of cells. Up to 100 distinct routable nodes and 500 input occurrences. Repeated nodes reuse a directed provider cell. Each input index retains its result, including missing and suspect coordinates. |
| legs(legs, request) | Ordered directed cells for requested {from,to} legs. At most eight legs per table chunk. Larger schedules avoid a full all-pairs matrix |
| cell | durationSeconds, distanceM or null, reason on failure, evidenceIndex and sourceIndex/destinationIndex for successful provider responses including unreachable cells |
| evidence | Profile estimate, mode, graph/profile revisions, fetchedAt (epoch ms), cacheAgeMs, stale, mock indicator, OSM attribution, key and per-node snap coordinates [lon,lat] / distanceM |

The cache lives in travel_db.provider_cache under OSRM/DSS_TABLE_V1. Its SHA-256 key binds ordered coordinates, entrance, quality, approach, profile URL and revision, graph revision, mock namespace and source/destination indexes. Fresh entries serve for seven days. A failed fetch may reuse real entries up to thirty days old, labelled stale. Cancellation and elapsed deadlines preserve earlier completed chunks and mark remaining legs unchecked. Freshness derives from the original provider fetch. OSRM v5.27.1 uses static profiles. Departure time and traffic forecasts are unsupported.

Example calls for a location with provider coordinates and an entrance:

```ts
const adapter = createDssRouteAdapter(config, travelDatabase, DSS_ROUTE_POLICY);
const request = { mode: 'DRIVING' as const, deadlineMs: parentDeadlineMs, signal };
const { cells, evidence } = await adapter.matrix([location, entrance], request);
const validated = await adapter.legs([{ from: location, to: entrance }], request);
```

A snap greater than 250 m returns SNAP_TOO_FAR and retains the provider's waypoint evidence. A null duration returns ROUTE_UNAVAILABLE. Each direction is independently evaluated. OSRM zero is retained as zero. Distinct occurrences can share a route node. A missing profile yields PROVIDER_NOT_CONFIGURED. The deployment operator must verify the actual graph/profile pairing because OSRM accepts arbitrary profile path segments. The factory rejects identical URLs and graph revisions across modes.

| Mode | Self-host evidence on 2026-12-05 |
|---|---|
| DRIVING | Six city centres and twelve actual Overture coordinates. Both table/leg and route step modes checked on a national Vietnam MLD graph |
| WALKING | NOT_CONFIGURED. No separate verified graph/profile in this workspace |
| CYCLING | NOT_CONFIGURED. No separate verified graph/profile in this workspace |

[Provider evidence and recovery instructions](../evidence/P1-07-provider.md).
