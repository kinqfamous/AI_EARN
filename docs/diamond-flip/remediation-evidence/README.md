# Remediation verification evidence

See [the implementation report](../remediation-report-2026-11-11.md) and [runbook](../remediation-runbook.md).

`test-index.json` records exact direct test commands and individual counts. There are 89 passing TAP tests, zero failures/skips, plus one passing non-TAP statistics script. The feature npm run additionally reports eight passing file-level entries for overlapping tests; do not double-count them.

Logs record the initial passing baseline and final feature, typecheck, lint and production build checks. Lint has the pre-existing image warning in `ManagementPage.tsx`. `source-sha256.json` identifies the reviewed implementation package, including uncommitted files and the new migration.

`flip-remediation-full-db.log` records failure before any database was started or migration applied: the Docker probe subprocess is blocked with EPERM. A direct shell probe also found Docker socket access denied. No SQL integration, concurrency, rollback, actual RLS/grants or query plan passed in this environment. The supplied full-chain harness and SQL fixtures are unexecuted pending a capable isolated environment.

`flip-remediation-dependencies.*` records registry DNS failure, not a successful advisory audit. No dependencies were upgraded.

React tests include actual server-rendered markup and focus-handler tests against a DOM facade. Network deadline tests use actual adapters with synthetic hung fetches. Neither is a real browser or database test. The older `../audit-evidence/` directory is preserved historical evidence; its original defect assertions are not final remediation tests.
