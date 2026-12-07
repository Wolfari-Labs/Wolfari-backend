# Dresscode synchronization with main — 2026-12-07

## Scope and inputs

Integrate the merged Dresscode workflow and clothing notices v2.1 into `main`.
This is a compatibility integration, not a new Travel DSS phase or approval.

- Target: `2231034b63989ec34df50f8b46a3bc6d16ea9e36` (`origin/main`).
- Dresscode source: `7d8f89b3a55ce1139665b1b2d0f2b7333ba2b607`
  (`origin/feat/dresscode-recommendations`, merged PR #42).
- Clothing notices implementation: `7ee4dd49c27e00e6a0521e06f5d97ecea0ed5c90`.
- Integration branch: `integration/dresscode-v2-1-main`.
- Remote main rewrote the old common history. The old `a1fa74d` and new `06c3248`
  baseline trees are identical. Apply the cumulative Dresscode delta to current
  main so its Travel DSS Phase 1 files remain intact.
- Unmerged PR #41 is outside this integration.

Existing local Finance/Automation and related edits were preserved in stash
`3ebfe628e6c9c82e995268ae46d49beb623fb08c`. The local preservation manifest is
`.cache/main-sync-20261207/local-changes.json`; these edits are outside the PR.

## Migration compatibility

Main already published Travel V007/V008 and Trip V008 for DSS. Keep their bytes,
checksums and migration histories, and append Dresscode as V009 in both services.
Readiness, checksum inventory and schema/history assertions include these V009s.
The former feature-branch validation report describes its original migration
numbers; this report records the main integration separately.

| Published migration | SHA256 retained |
| --- | --- |
| Travel V007 | `9439a846a433ce2dca083991fd5f7a36c0a61d6441d16cf2746f028cb3afa708` |
| Travel V008 | `b9c7ccdb08cd2e5fe0d451117c4ce0bb503ff5b87183de3d8fbe88ee9e609161` |
| Trip V008 | `78e8b61b44f4388a62eeaf5244e013527729e9dc76531a5525b31b79e7b753c9` |

Preserve DSS PlanningFacts, nullable acquisition timestamps, place occurrence
identity, manual overrides, provider provenance, search scope and proto fields.
Focused compatibility tests cover the affected Plan projections.

## Validation checkpoint

Status: PR_OPEN. Remote refs were fetched again after validation and still match
the inputs above. Tested staged tree:
`012fc057aae5bcfae2d47ba928112c6e18c2b083`. Subsequent changes to this report
only add evidence.

| Command | Observed result |
| --- | --- |
| `corepack pnpm install --offline --frozen-lockfile` | PASS |
| `corepack pnpm contracts:generate` | PASS |
| `corepack pnpm build` | PASS, all workspace build targets |
| `corepack pnpm lint` | PASS |
| `corepack pnpm exec vitest run --maxWorkers=4` | PASS, 3,002 tests / 232 files |
| `node scripts/contracts.mjs lint` | PASS |
| `node scripts/contracts.mjs check` | PASS, generated sources reproducible |
| `corepack pnpm contracts:rest` | PASS, 177 operations and 6 OpenAPI tests |
| `node scripts/ci-contract-breaking.mjs origin/main` | PASS, no breaking changes |
| `corepack pnpm dss:test` | PASS, receipt typecheck, 20 Node tests, 24 Vitest tests |
| `node scripts/database-integration.mjs` | PASS, 41 groups on isolated PostgreSQL |
| `node scripts/trip-integration.mjs --dresscode` | PASS, 14 groups on isolated Compose |
| `git diff --cached --check` | PASS |

Database assertions observed 90 model tables, five history tables and 90 foreign
keys after new installation and replay. Published DSS migrations stayed
byte-identical to main. All 155 DSS paths and 44 added Dresscode source files were
preserved; there are no deleted main files or unresolved conflicts.

Local logs are under `.cache/main-sync-20261207/` and are not release artifacts:

| Log | SHA256 |
| --- | --- |
| `vitest.log` | `1978e92cac645ab07a4cbd2c47fda02499d2a291f1522192a19974d2de486e5e` |
| `database-integration.log` | `0baa2b13c435574e3a95e62a8e02bb343fac4d8a2f47fdaa2ceb422076989dcf` |
| `dresscode-integration.log` | `669adab372931129fcc83c6208fc826918d58232364a94384174fe94ec37def3` |
| `dss.log` | `9784ac710368d6b89823d8909040fc7f6eef8fa3b2d8ba73851fadf491a11154` |

All validation processes finished; their isolated test stacks were removed by
their harnesses. No production migration or dataset activation was performed.
Travel DSS phase state and approvals remain those of main.

## Handoff and durability

- Implementation commit: `610e74f422bb760486604f63b1fea4983252d3fe`.
- Implementation durability: REMOTE_VERIFIED. `git ls-remote` verified that commit
  on `origin/integration/dresscode-v2-1-main` after push.
- PR: [#43 into main](https://github.com/Wolfari-Labs/Wolfari-backend/pull/43).
  GitHub verified the base as `main`, head as `integration/dresscode-v2-1-main`
  and state as OPEN. Remote CI was IN_PROGRESS when the PR opened.
- Local `main` now matches `origin/main` at the target SHA. The former local
  `a1fa74dcc45dca1e3cdc241cdfaf29bc9256bc5f` is preserved at
  `backup/main-before-remote-sync-20261207`.
- All 32 unrelated local files were restored outside the commit. After Git line
  ending normalization, 31 match their preserved stash content exactly. The
  runtime inventory combines the restored route fingerprint with current main;
  REST inventory and contract reproducibility checks pass after restoration.
  The two previously untracked tests are present. The stash remains as backup.
- No local validation job or unknown mutation remains. Runtime evidence above
  applies to the committed integration, before restoring unrelated local work.
  The next action is review of PR #43 and its CI results; no further local
  migration, dataset rebuild or Travel DSS phase work is required for this sync.
