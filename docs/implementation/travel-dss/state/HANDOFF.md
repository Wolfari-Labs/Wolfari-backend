# Bàn giao Phase 3

checkpoint_id: CP-20261206T011806Z-31

Release snapshot eba6873. Fresh build (1186 files) dist 243e4c6c and source 7ec78776 reproduced byte-for-byte in independent checkout. Actual 6/6 region Apply, verifier, load, Trip and PG tests passed. Both REST checks found one old digest of recommendation-proxy.ts with all 167 endpoint definitions identical. CI 47591498255 failed both contract legs and an invitation test at Docker restart. Launcher rerun and restored OSRM collided with limited host memory; rerun affected steps sequentially after fixture stop.

Read acceptance strict receipt, release-01 suite and ci-47591498255-1.json; fix single REST fingerprint, repeat affected gates and rerun CI at corrected SHA. Run python -B ../Wolfari-backend/.local/dss/p3-build-capacity.py once host is available, preserve namespace and inspect job.json on interruption.
