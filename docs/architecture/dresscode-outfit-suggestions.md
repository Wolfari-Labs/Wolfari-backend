# Dresscode follow-up — 2026-12-08

Branch: `feat/dresscode-outfit-suggestions`.
Base: `9e8ba2ea6f6bc684514420ffc18de8eebf0900ab` on freshly fetched `origin/main`.
Imported follow-up: `b2640c3`, preserved on
`backup/dresscode-outfit-before-main-sync-20261208`.
Durability: LOCAL_ONLY.

This follow-up saves the backend changes made for the Dresscode web demo,
on top of the existing color recommendations and clothing notices. It does
not add a new outfit-generation model or advance the Travel DSS phase.

## Changes

- Add color options to an open poll without changing existing options or votes.
- Return the active eligible voter count for poll participation.
- Delete a Dresscode by cancelling its proposal/open poll, ending its active
  decision and removing its Plan mirror. Preserve votes and audit history.
- Reject duplicate exact scopes across proposals, active decisions and legacy
  Dresscodes. Cover direct creation, polls and applying saved suggestions.
  An existing Dresscode must be deleted first; an open poll can accept colors.
- Preserve permission, deadline, Plan version and idempotency checks.

Trip migration `V010` permits appending options while a poll is open.
Published migrations remain unchanged. Readiness, checksum inventory,
database harness expectations and OpenAPI/runtime inventory are updated.
The branch retains main's merged Travel DSS and observed-weather changes.

## Validation and workspace preservation

Automated test suites were not run for this follow-up, as requested by the user.
Earlier demo launches compiled and started the broader local working tree;
that is not isolated validation of this commit. Both demo servers were then
stopped at the user's request.

Finance/Automation, contract changes and the unrelated Trip cover upload fix
remain outside this commit. Shared Gateway error handling is staged only for
Dresscode scope conflicts; the staged runtime inventory fingerprints that
selected source. No push or new PR is part of this task.
