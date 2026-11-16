# Total Supply includes burned diamonds

User-requested reporting definition update, 12 November 2026.

The four public metrics now use:

```
Total Supply = Lifetime Minted
Total Supply = Circulating Supply + Staked / Locked + Total Burned
Circulating Supply = Total Supply - Total Burned - Staked / Locked
```

Burned diamonds remain in the historical lifetime total. They do not become spendable again. Minting, burn operations, wallets, reservations, game accounts and all authoritative accounting sources are unchanged.

For the user's screenshot, the expected Total Supply under this definition is 4,167: 2,908 circulating + 288 locked + 971 burned. This is an example derived from the screenshot, not a hardcoded value or a new live database measurement.

## Implementation

The existing `get_public_roadmap_supply` RPC already supplies `lifetimeMinted`. Its internal `totalSupply` field retains its original outstanding-supply meaning, preserving the installed database function and avoiding a live migration.

The server first verifies the existing snapshot:

```
RPC totalSupply = lifetimeMinted - totalBurned
RPC totalSupply = circulatingSupply + stakedLocked
```

It then maps `lifetimeMinted` to the public API's `totalSupply`. The browser validates the new public identity including burns. No burned value is added twice, and no raw unreconciled response is accepted. The public payload still contains only the same four metrics, timestamp and status. The snapshot cache key was bumped to v3 so previous cached API values are not reused by the new server code.

Three article text blocks were changed: the Total Supply definition and the two accounting formulas. All other approved article wording and all milestone data remain unchanged. A test reverses only those authorized edits and verifies the original content checksum.

## Files changed in this update

- `src/lib/roadmap/supply.ts` — preserve RPC reconciliation; publish lifetime minted as Total Supply.
- `src/lib/roadmap/supply-client.ts` — validate Total Supply against circulating + locked + burned.
- `src/lib/roadmap/supply-server.ts` — bump shared snapshot cache version.
- `src/components/roadmap/SupplyDashboard.tsx` — update card definition and displayed formulas.
- `src/lib/roadmap/content.ts` — update the three affected definition/formula blocks.
- `tests/roadmap.test.mjs` — update burn lifecycle expectations and add screenshot/total-preservation cases.
- `tests/roadmap-repair.test.mjs` — updated public expectations, approved-copy preservation check and fully burned-supply case.
- `tests/roadmap.browser.mjs` — update the synthetic public fixture and rendered total expectation.
- `docs/roadmap-implementation.md` and `docs/roadmap-repair.md` — link this superseding definition update.
- `docs/roadmap-total-supply.md` — this record.

## Validation and rollout

Passed: `npm run typecheck`, `npm run lint`, `npm run build`, `node --experimental-strip-types tests/roadmap.test.mjs` (14/14), and `node --experimental-strip-types tests/roadmap-repair.test.mjs` (21/21). Lint retains the existing ManagementPage next/image warning. Tests cover the user's example, unchanged total after a finalized burn, all-zero supply, completely burned supply, exact integer handling and reconciliation rejection.

`node tests/roadmap.browser.mjs`, with the temporary Playwright environment documented in the repair report, passed all 15 scenario groups across mobile/desktop light/dark layouts, including formatted `1,000` Total Supply from the synthetic lifetime-minted fixture, zero values, reconciliation errors, Retry, timeout and visibility refresh behavior. These browser checks do not mutate financial records. `git diff --check` also passed.

Deploy the API and client together through the separately authorized application rollout. **No new SQL migration is required.** Any older HTTP/CDN response may need cache invalidation or up to five minutes to expire; the client safely rejects old-format identities meanwhile. No live migration or deployment was performed by this update. Earlier implementation/repair reports describe the original definition and historical rollout state; this report supersedes their public Total Supply definition.
