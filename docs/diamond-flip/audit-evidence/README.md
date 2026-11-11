# Diamond Flip audit evidence — 11 November 2026

These files support [the audit report](../pre-launch-audit-2026-11-11.md). They do not change application behavior and contain no production financial data or environment secrets.

- `source-sha256.json` identifies the working-tree source files examined, including uncommitted files.
- `audit-*.log` records individual direct test executions. `diamond-audit-tests.log` is the additional npm run of the same seven feature/terms files; do not double-count those files.
- `diamond-audit-types.log` and `diamond-audit-lint.log` record successful checks; lint has one existing image warning.
- `independent-checks.mjs` imports real quote/date/proof helpers and asserts the observed behavior, including known defects. Passing these checks is evidence of the defects, not evidence they are fixed.
- `financial-oracle.py` uses exact rational shares and integer diamond buckets to test an independent mathematical model. It does not execute PostgreSQL and does not claim to reproduce PostgreSQL numeric rounding, locks, triggers or RLS.
- `diamond-audit-model.log` contains the final corrected-fixture model run. The initial large-pool fixture was underfunded and failed its nonnegative-wallet assertion; only synthetic starting funding was corrected before rerunning.
- `diamond-audit-dependencies.*` records the failed npm registry audit request. No usable vulnerability result was obtained.
- `diamond-audit-installed.json` is the nonsecret installed top-level dependency inventory.

From the repository root, reproduce the independent checks without a database or network:

```sh
node --experimental-strip-types docs/diamond-flip/audit-evidence/independent-checks.mjs
python3 docs/diamond-flip/audit-evidence/financial-oracle.py
```

Database harness attempt:

```sh
DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres node scripts/test-diamond-flip-db.mjs
```

The harness failed before connecting: `spawnSync /usr/lib/postgresql/18/bin/psql EPERM`. Its dedicated `/tmp/diamond-flip-pg` socket directory and PostgreSQL server binaries were absent. No database was created and no SQL financial scenario executed. Do not point this test at a shared or real database; its source deliberately ignores arbitrary connection URLs and validates a disposable local cluster.

No live database/deployment/browser verification is represented by these artifacts. See report section K for all blocked checks.
