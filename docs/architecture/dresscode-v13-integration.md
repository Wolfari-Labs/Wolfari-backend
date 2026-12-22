# Dresscode v13 integration

Updated: 2026-12-10.

The current outfit-library workflow uses `Wolfari_Dresscode_3_tieu_chi_v13.json`
through a typed, self-contained source snapshot. Its curated library exposes 62 styles,
including 20 library-only styles, and ranks candidates from 35 category mappings
or a reviewed exact destination identity. The previous v4 engine remains available
for historical compatibility; new workflow calls use `dresscode-v13-recommendation.ts`.

## Catalog and persistence

- The source SHA-256 identifies the supplied dataset; the original JSON/XLSX are unchanged.
- The original 77-style source snapshot remains unchanged. The current library hides
  Clean Fit, Retro Tracksuit 90s and redundant Casual names while retaining their
  persisted identities for previously saved choices. Casual and the added Đồ bộ
  nhiệt đới remain available under their current display names.
- Curating the 244 source candidate rows leaves 154 active scope/place/style mappings,
  retaining all 157 variants for those visible styles. Photo/activity restrictions
  apply after deduplication, so an ordinary duplicate cannot bypass a stricter condition.
- `korean_casual` retains its existing exact name. Renamed IDs `normcore` and
  `nautical_casual` use `v13:normcore` and `v13:nautical_casual` for new writes.
  All 58 historical ID/name pairs remain valid and readable.
- Trip V020 extends the exact outfit-reference validator to 134 accepted pairs.
  It does not rewrite any option, vote, decision or prior migration.
  V021 accepts the current Casual name alongside its historical name; V022 adds
  Đồ bộ nhiệt đới without changing historical references.
- The follow-up image update displays supplied and researched external references.
  Each reference retains its source, attribution and review status; original source
  review fields remain unchanged. See `dresscode-v13-images.md` for coverage and
  verification. Style palettes remain empty because color selection is independent.

## Exact destination identities

`dresscode-v13-destinations.ts` records reviewed provider/place pairs. The current
active local POI snapshot and `data/poi/danang_golden.csv` support only
`WOLFARI / dn-pho-co-hoi-an` → `hoi_an_old_town`.

The other 19 editorial destinations remain explicitly unbound and use category
fallback. In particular, the whole Bà Nà park/cable-car-base pin is not a verified
identity for its French Village. No runtime name, address, province or trip-title
matching invents an exact destination. A later binding requires an actual POI
identity and review; this integration does not modify the POI dataset.

## Ranking and hard conditions

Only three factors contribute to ranking:

`S = 0.5 * place_fit + 0.3 * trend_fit + 0.2 * weather_comfort_fit`.

The following values are explicit editorial application policy, not measured
preferences or scientific suitability:

- Category fallback place fit: 0.7; exact ordinary mapping: 0.9; exact distinctive mapping: 1.
  Source order, editorial priority, family, demographics and group size add no score.
- Seven source styles explicitly referencing the already-reviewed survey groups reuse
  those dated broad-group proxies. The source is the 209-person research registry
  already present in `concept-ranking-data.ts`; validity runs from 2026-10-08 through
  2027-04-06 under the existing 180-day application freshness policy.
  Unsupported, expired or unpublished evidence receives zero trend boost.
  These proxies never authorize a live-trend label.
- Weather comfort uses explicit style profiles: heavy layers favor cool/cold,
  light beach clothes favor warm/hot, hot weather reduces the denim/suit/tracksuit
  proxy, and otherwise flexible clothing receives the stated neutral 0.5 proxy.
  Unknown weather has no score; remaining weights are normalized by 0.8.

Persisted BLOCK conditions exclude the style from the entire requested scope,
including occurrences where it was not a candidate. Photo/theme, swimming,
trekking and resort facts only control eligibility. Heavy layers are withheld
when weather is unknown or hot; light beach clothes are withheld in verified cold.
Swimwear requires an explicit swimming activity plus an acknowledged venue rule.
These rules do not certify equipment, materials, cultural appropriateness or venue
permission; unresolved conditions retain `review_required` and source cautions.

An occurrence without a date or place type stays in the coverage
denominator as uncovered. It no longer removes every suggestion for the scope: styles
that still meet the unchanged thresholds (TRIP 0.7 overall and 0.5 per day, DAY and
SESSION 0.6) are returned with `missing_context_activity_ids`, and `missing_context`
names the fields to add. Below the thresholds the result remains `NEED_CONTEXT`.

There are at most three unique suggestions in total. ACTIVITY scopes prioritize
destination-specific choices, then Casual; wider scopes start with Casual.
Destination-specific choices remain separate and may span a wider scope only when
they fit every selected occurrence.
DAY/SESSION require 60% coverage; TRIP requires 70% overall and at least 50% on
each day. Missing categories/dates do not disappear from the requested scope.
Duration weights aggregation only, with an explicit 60-minute fallback; TRIP
averages eligible per-day means equally. Stable IDs break score ties.

## Weather and read-only boundaries

The outfit-library read first closes a repeatable-read snapshot, then calls
Travel's existing `RankDresscode` RPC. Its additive `outfit_context` projects
resolved category/environment and provider weather without changing color ranking.
Only matching-scope, same-day, fresh (three hours), non-mock OPEN_METEO evidence
from an outdoor occurrence is accepted. No client preview can supply weather,
venue approval, provider identity or scoring fields.

Provider failure leaves the library usable with unknown weather. Before returning,
Trip rechecks current membership, archive state and Plan revision. This read does
not write Plan, operations, receipts, polls, votes or decisions. The legacy Travel
color model and its two stored coefficients are unchanged.

## Delivery and checks

The Web browser mirror and OpenAPI-generated types use the same catalog, policy
and recommender. The UI permits the 62 curated styles in manual search, displays sourced
external reference images and shows up to three recommendations. Image display
does not change the independent review status in the source dataset.

Validation covers catalog integrity, executable API schemas, contextual ranking,
historical ID/name preservation, isolated PostgreSQL upgrade/replay, poll history
immutability, provider failure and membership/revision races. V020 is registered
in the forward checksum manifest and required by Trip readiness.

The integration prepares code and migration only. It does not apply pending
migrations to an existing user database, alter environment credentials or deploy
services. The observed demo database was still at Trip V010 and Travel V009 at
the time of review; all migration verification uses disposable PostgreSQL.
