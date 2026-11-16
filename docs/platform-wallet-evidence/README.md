# Platform Wallet audit evidence

See [the implementation report](../platform-wallet-implementation-report.md) for accounting, permissions, audit findings and staging requirements.

Actual command output:

- `focused-tests.log`: input, fresh-MFA, receipt and API tests.
- `database-tests.log`: eight treasury database scenario groups, including nonempty historical records before migration.
- `campaign-integrated-db.log`: 17 campaign groups with the treasury migration and actual staff-only audit constraint.
- `browser-tests.log`: 320/390/768/1280px light/dark plus transfer, burn, MFA failure, lost-response recovery, reload retry and moderator exclusion.
- `typecheck.log`, `lint.log`, `build.log`.
- `regressions.log`: full suite; two documented baseline failures remain.
- `format.log`: formatting of the new/updated implementation and tests.

Screenshots use synthetic fixtures: `burn-320-light.png`, `burn-320-dark.png`, `burn-1280-light.png`, `burn-1280-dark.png`. They do not show production balances or real financial actions.

Database runner commands:

```sh
PLATFORM_WALLET_TEST_TARGET=disposable-local-postgres npm run test:platform-wallet-db
CAMPAIGNS_TEST_TARGET=disposable-local-postgres CAMPAIGNS_INCLUDE_PLATFORM_WALLET=true npm run test:campaigns-db
```

Prepare PostgreSQL 18 with data at `/tmp/earning-pg/data`, a Unix socket at `/tmp/earning-pg`, port `55481`, and `listen_addresses=''`. Both runners reject arbitrary hosts/data directories and ignore application database URLs/credentials. Each creates and drops its own test database. The optional campaign integration flag applies only the fixed treasury migration path; it does not accept arbitrary migration input.

Browser verification requires a local production build served at `127.0.0.1:3107`, an installed Playwright module through `PLATFORM_WALLET_BROWSER_MODULE`, and optional isolated `PLAYWRIGHT_BROWSERS_PATH`. The test intercepts application APIs and external auth requests. No live Supabase TOTP, real treasury operation or remote migration is performed.


2026-11-13 treasury security/visibility update: see [the new audit](../treasury-access-visibility-audit.md). Final evidence is in `treasury-security-db.log` (8 groups), `security-campaigns-db.log` (17 groups), `security-browser-tests.log` (17 groups), `security-full-tests.log` (334/336; same two baseline failures), and `security-{typecheck,lint,build}.log`. Public screenshots use synthetic fixtures only.
