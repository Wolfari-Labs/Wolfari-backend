# Bàn giao Phase 3

checkpoint_id: CP-20261206T010753Z-30

Six-region actual acceptance passed on isolated activated clone with 2/2 conditional scheduled per region and APPLIED receipts/readbacks. First Hanoi cold DB query timed out; preserve failure and subsequent identical successful search. Real OSRM legs (seconds) 01 159, 22 116.1, 31 203.1, 46 73.6, 48 101.2, 79 117. E8dc767 milestone remote verified. Full G3 release decision pending.

Commit reviewed candidate fast-forward; publish integration branch. Run pnpm final build/contracts/unit/lint/dev:test/db:test/trip:test/dss:integration:test/resilience with code/config/build fingerprints. Release workers sequentially measure six regions and cap workloads on the clone. Retrieve GitHub Actions exact candidate receipt before G3.
