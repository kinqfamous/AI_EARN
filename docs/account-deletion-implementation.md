# Account deletion implementation status

The approved financial rule is to burn the exact remaining available Diamond balance after voluntary closure has been verified and all financial obligations are resolved. An eligible withdrawal may be completed first. A below-minimum balance can be burned in full. Closure itself charges no fee and pays no account or pool.

## Implemented accounting

The migration adds a private account deletion journal, a financial blocker query, and an internal burn function. A finalization transaction can record one burn per account and request. The function locks the account and wallet, compares the acknowledged balance against the current balance, checks known financial obligations, and updates the wallet and journal together. Replaying the same request returns the original amount. A closed wallet rejects subsequent writes. The public supply total counts the journal once as burned Diamonds and uses the existing mint sources. The journal has no foreign key to Auth or the wallet so its amount survives identity and wallet cleanup. The journal contains only a request UUID, internal account UUID, amount, reason and timestamp.

The primitive is private to database owners. It has no grant to app roles or route that performs a burn. The wallet guard covers wallet changes after a burn. It does not prevent operations that can create obligations before touching a wallet. The full application and database closure gates must exist before the primitive is wired to a request.

## Requirements still open

- **Identity and workflow.** Implement Settings request and consent UI, live balance and USDC quote, same-account recent password or Google proof, MFA, request rate limits, and a resumable worker with an administrative retry view. Confirm matching OAuth and session revocation behavior in an isolated Supabase environment.
- **Financial closure.** Gate new accrual and discretionary activity from the point a deletion request is accepted while allowing existing settlements and withdrawals. Include jobs, privileged mutations, direct RPCs and operations without wallet writes. Resolve expired deposit intents, fractional commissions, outstanding prize entitlements and disputed task rewards through their existing settlement paths. Confirm how to close remaining fractional or noncash rewards that cannot be settled using existing operations.
- **Historical records.** Withdrawals, payment intents and receipts, referrals, prediction entries, Diamond Flip, staking, and community rewards include restrictive references to Auth users. Historical mint sources in some cases cascade with the Auth user. A direct Auth deletion can therefore fail or erase historical mint evidence. Design a record-by-record preservation or anonymization migration, and reconcile supply, custody and referral history before removing the Auth identity.
- **Personal data.** Inventory and remove account profile, preferences, chat and legacy chat, notifications, activity, saved prompt data, support or task proofs, Google identity, and any files introduced by separate features. Review email delivery records, provider retention and backups. Verify that public views no longer resolve the user's identifiers.
- **Privacy and abuse.** Confirm justified retention and an expiry policy for any identifiers used to prevent recreation abuse, and the deletion exceptions and processing timeline that apply to retained records. The public policy describes the future Settings feature separately from the current contact route.

No public account deletion endpoint is included in this branch. The accounting migration is for isolated review and testing until the complete workflow is ready. The hosted Supabase project was not modified.
