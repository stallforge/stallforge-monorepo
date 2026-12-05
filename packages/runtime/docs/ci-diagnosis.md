# CI diagnosis notes

Checklist for cases where GitHub CI fails while the same suite passes locally.
Sibling-head skew does not apply in the monorepo (one checkout, one lockfile).

| Cause                                       | How CI differs                                               | Evidence                              | Fix                                                                       | Status          |
| ------------------------------------------- | ------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------- | --------------- |
| Sibling working-branch heads vs local trees | N/A (monorepo)                                               | —                                     | Dropped sibling pin file and clone action                                 | ruled out       |
| `file:` links vs workspace installs         | Local and CI both use workspace links from the root lockfile | `npm ls -w` on the runtime package    | Keep workspace links; no pin file                                         | ruled out       |
| Fewer CPUs / slower disk                    | GitHub runners have fewer cores than a local desktop         | job timing artifacts                  | Per-file timeout + shard runner; poll instead of fixed sleeps where found | needs owner log |
| 57P01 from database drops                   | Parallel files on one server                                 | `test-results/pg-retries.json`        | Unique scratch names; one retry only for known termination text           | fixed           |
| PostgreSQL version drift                    | Merge gate is 18; 16 and 19 run nightly                      | nightly `postgres-16` / `postgres-19` | Assert shared SQL behavior                                                | needs owner log |
| Node 24 vs 26                               | Unit matrix both; PostgreSQL Node 24 nightly                 | nightly `postgres-node24`             | Feature checks for version-specific APIs                                  | needs owner log |
| Timing assumptions                          | Shared runners are noisier                                   | slowest-10 summary                    | Poll with ceiling, do not delete assertions                               | needs owner log |

## Artifacts

Every PostgreSQL job uploads `packages/runtime/test-results/` (timing, failures, retries) with `if: always()`. The step summary lists the ten slowest files when `pg-timing.json` exists.
