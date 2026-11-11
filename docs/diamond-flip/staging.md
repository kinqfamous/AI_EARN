# Diamond Flip shared testing and launch workflow

The Netlify testing alias/branch and `aiearn.chat` intentionally use one Supabase
Auth project, wallet set, pool, positions, claims, withdrawals and ledger. Testing
transactions are real and remain in the shared history. Deploy aliases do not get a
separate game state or financial pool.

## Netlify configuration

Set `DIAMOND_FLIP_ENABLED=true` in the Netlify **Functions** scope for the deploy
contexts where new Diamond Flip participation should be possible. This is a server
master switch for new wagers and liquidity deposits. Keep the existing
the shared `SUPABASE_URL` (or existing `NEXT_PUBLIC_SUPABASE_URL`) and
`SUPABASE_SERVICE_ROLE_KEY` in Functions, and the matching
`NEXT_PUBLIC_SUPABASE_URL` plus the public auth key in Builds. The browser URL must
match the server project URL. No second database or game tester enrollment is used.
The Netlify origin allowlist below is only a CSRF check; it does not select a
separate game state or financial database.

The switch does not control the global game state. The super-admin panel controls
Active, Coming Soon and Paused. Both the testing link and production use that same
state. The code trusts only the exact first-party origins `https://aiearn.chat` and
`https://testing--aiearnchat.netlify.app`; the request Host must still match the
Origin and authentication remains required. No Netlify allowlist variable is needed
for these two hosts. Netlify's `--alias` creates a draft alias, not a branch deploy.
Deploy it with `npx netlify-cli deploy --build --alias=testing`. The draft alias
shares database state and does not create a testing-only game mode. If the code is
already public in production, setting Active allows eligible production users to
participate too.

## Admin availability controls

- **Active** immediately allows new participation when the server switch, financial
  reconciliation, current terms, maintenance, account and audience checks pass. It
  clears a prior launch schedule. The panel warns that this applies to production.
- **Coming Soon** requires a future date and time in the administrator's displayed
  timezone and stores the timestamp in UTC. It blocks new wagers and deposits on all
  deployments and shows the shared countdown. Server/database time activates the
  game at or after the timestamp without needing a scheduled function at that exact
  moment.
- **Paused** blocks new wagers and deposits and clears any scheduled reopening.

Existing accepted flips continue settlement and recovery. Claims, position mode
changes, withdrawal requests and the existing 24-hour withdrawal processing remain
available. Availability changes do not alter financial records.

`DIAMOND_FLIP_ENABLED` must be true for new wagers and deposits. If disabled, the
admin diagnostics and game page report that server switch; read access, accepted
settlement, claims and withdrawals continue to use their existing backend paths.

## Database and release steps

The additive migration `202611100005_diamond_flip_three_state_launch.sql` replaces
the branch-specific status rules with one shared state and UTC schedule. It updates
only the configuration row's obsolete state/control fields. Wallets, pool, positions,
flips, withdrawals, claims and ledger records are not modified. The full migration
chain `202611100001` through `202611100005` must be reviewed and applied to the
intended Supabase project before deploying this code. This implementation has not
applied a remote migration. Verify admin diagnostics, grants, reconciliation, terms
and the Earn More Games registry after application.

The Netlify scheduled function remains a recovery worker for accepted flips and
eligible withdrawals. Scheduled activation does not depend on it.

## Local verification

```bash
npm run typecheck
npm run test:diamond-flip
DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres npm run test:diamond-flip-db
node --experimental-strip-types --test tests/*.test.mjs
```

The database runner is hard-guarded to its disposable local PostgreSQL socket and
rejects other targets. Do not run automated balance mutations against shared
Supabase. Do not push, merge, deploy, or apply migrations without an explicit release
decision.
