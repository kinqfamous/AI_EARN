# Local campaign verification evidence

See `../tasks-quests-implementation-report.md` for scope, results, baseline failures and staging limits.

Logs record actual local commands. Database tests use a disposable PostgreSQL cluster under `/tmp/earning-pg` with no TCP listener, never remote Supabase. Browser tests use a loopback Next.js server, synthetic sessions and intercepted application/remote calls; screenshots show UI fixtures, not real balances or production campaigns.

The complete repository regression run has two failures reproduced against original code. Financial transaction tests and focused campaign tests passed. No production-readiness claim is made.

## Repeat locally

Use PostgreSQL 18 server/client binaries. Create a fresh disposable cluster at `/tmp/earning-pg/data`; do not point these tests at an existing application database. The runner explicitly checks its directory and lack of a TCP listener:

```sh
mkdir -p /tmp/earning-pg
/usr/lib/postgresql/18/bin/initdb -D /tmp/earning-pg/data -A trust --no-locale
/usr/lib/postgresql/18/bin/pg_ctl -D /tmp/earning-pg/data -l /tmp/earning-pg/server.log -o "-k /tmp/earning-pg -p 55481 -c listen_addresses=''" start
CAMPAIGNS_TEST_TARGET=disposable-local-postgres npm run test:campaigns-db
/usr/lib/postgresql/18/bin/pg_ctl -D /tmp/earning-pg/data stop
```

This session extracted missing server/runtime packages under `/tmp/earning-pg/server` and supplied their library path; it did not install a system PostgreSQL service. The binary prefix can differ when preparing the cluster; the runner expects the PostgreSQL 18 `psql` client at its existing system path.

For browser checks, supply an installed Playwright module using `CAMPAIGNS_BROWSER_MODULE`, run the built app on `127.0.0.1:3107`, and execute `npm run test:campaigns-browser`. `PLAYWRIGHT_BROWSERS_PATH` may point to an isolated browser download. Tests block non-local application services and intercept financial endpoints. Screenshots are overwritten with each run.
