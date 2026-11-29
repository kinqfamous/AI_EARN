# AI EARN email delivery optimization

**28 November 2026 · Local implementation based on `main` at `b3fe0ea` and the existing email status migration**

The repository’s email relay now runs every five minutes. Native PostgreSQL verified the post-commit wakeup, and synthetic throughput reached the original theoretical ceiling of 1,500 messages/hour. The hosted environment still needs the migration, Edge update and Vault configuration before the cadence is published.

## Delivery changes

Email stays in the existing outbox. A statement trigger recognizes newly inserted, due, first-attempt password-change alerts, payment receipts, withdrawal acknowledgements and completion receipts, and subscription activation confirmations. It queues at most one authenticated `pg_net` wakeup per originating transaction. PostgreSQL commits the outbox row before the extension starts HTTP. Rollback and duplicate event keys create no wakeup. A missing or failed wakeup leaves the durable row eligible for scheduler recovery. The original operation never waits for Resend. Signup confirmation, verification resend and password reset links continue through Supabase Auth. [Original email investigation](aiearn-email-scheduler-investigation.md) · [Post-commit pg_net behavior](https://supabase.com/docs/guides/database/extensions/pg_net)

The wakeup uses its own credential, separate from the existing cron and subscription-expiry secret, and only claims first-attempt urgent work. The scheduled lane still activates and drains campaigns, delivers non-urgent notices, and recovers all due retries and expired leases. A shared 30-second dispatcher lease prevents the two Edge invocations from pacing Resend independently. Per-message claim updates still use `SKIP LOCKED`, and delivery status writes filter by the claimed row’s lease timestamp. A contending urgent wakeup makes one short claim retry. A contending scheduled run can retry within a bounded 6.5-second handoff window. A known provider cooldown beyond that window ends the run without extra polls. A lease still held after the handoff leaves the queued work for a later eligible invocation.

Each invocation claims up to 25 rows at a time, preferring urgent mail. At most eight batch rows are processed concurrently. Provider starts are spaced for at most eight sends per second by default and can be configured lower. The scheduled run may take up to eight bounded batches within a 22-second work budget. The urgent lane has a nine-second budget and up to two batches. Unstarted rows return to the queue with their attempt budget restored. A provider 429 pauses new sends and stores the shared cooldown, using the provider's `Retry-After` when supplied. Resend uses per-team rate limits and quotas. The deployment needs a cap that leaves room for other team traffic. [Resend rate limits](https://resend.com/docs/api-reference/rate-limit)

Existing provider idempotency keys, versioned templates, campaign status checks, marketing consent, suppression, signed webhook processing and retry backoff remain in use. Successful and suppressed row updates remove action links in the same write. A provider acceptance followed by a status-write failure remains recoverable under the existing ten-minute message lease and the same provider key. Resend keeps keys for 24 hours. Ambiguous sends beyond the provider window still require operator reconciliation before replay. [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)

Migration `202611280006_email_dispatch.sql` adds advance wakeup and dispatcher coordination. The preceding `202611280003` campaign-status optimization remains in place. Empty scheduled execution uses the same two database round trips, campaign sync and initial claim. The worker does not invoke Resend, release a lease or request more batches on an empty queue. A nonempty scheduled run may claim additional batches and perform final campaign synchronization and lease release. [Migration](../../supabase/migrations/202611280006_email_dispatch.sql) · [Worker](../../supabase/functions/send-emails/index.ts)

## Synthetic performance

The real old and new worker handlers ran under a virtual clock against mock HTTP responses. Database calls were modeled at 85 ms and provider calls at 110 ms. Every tested recipient used a shared versioned marketing template and the existing per-recipient campaign and consent checks. Drain times start at the first tick and include the final worker duration. The five-minute column is a model, excluding initial tick alignment, network variance, concurrent arrivals, outages and provider quotas.

| Campaign recipients | One-minute baseline runs | Five-minute candidate runs | Baseline drain | Candidate drain | PostgREST calls, old → new |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 5 | 1 | 4 min 10 s | 15 s | 624 → 509 |
| 500 | 24 | 4 | 23 min 11 s | 15 min 18 s | 3,119 → 2,536 |
| 1,000 | 48 | 8 | 47 min 8 s | 35 min 18 s | 6,240 → 5,072 |
| 5,000 | 239 | 40 | 3 h 58 min 2 s | 3 h 15 min 18 s | 31,194 → 25,360 |

The baseline processed 21 rows in a full tick under the fixture, for 1,260 sends/hour. The candidate processed 125 rows in a full tick in 18.44 simulated seconds, for 1,500 sends/hour at five-minute cadence. The old full tick took 13.45 simulated seconds. The fixture recorded one provider acceptance per recipient. For 5,000 campaign messages, modeled active worker time fell from 3,201.49 seconds to 737.60 seconds across all ticks. This is a controlled comparison with one worker and fixed latency. A lower team rate, competing urgent work, slow database operations and provider 429s can reduce capacity. There is no deployed throughput or inbox-delivery measurement.

## Timing and infrastructure

| Measure | Existing | Candidate or five-minute projection |
| --- | --- | --- |
| Scheduled invocations | 1,440/day, 43,200/30 days | 288/day, 8,640/30 days at five minutes |
| Idle database round trips per tick | Two | Two |
| Initial scheduled database round trips at every healthy tick | 2,880/day, 86,400/30 days | 576/day, 17,280/30 days at five minutes |
| Transactional receipt acceptance | 450 ms inside the modeled worker, plus tick wait | 365 ms inside the modeled urgent worker, plus the post-commit wakeup transit |
| Single receipt PostgREST calls | Eight | Seven on urgent path |
| Immediate invocations | Zero | At most one attempted wakeup per eligible originating transaction, with no wakeup for ordinary mail or duplicate inserts |
| First tick wait for non-urgent mail | Mean 30 seconds, under 1 minute without backlog | Mean 2 min 30 s, under 5 minutes without backlog |
| Retry deadline and stale lease | Existing backoff and ten-minute lease, then the next minute tick | Same backoff and lease, then the next five-minute tick |

For a first transient failure, the 60-second backoff is followed by the next recovery tick. With a uniform phase and free queue slots, the modeled wait from failure to retry opportunity is 90 seconds at one minute and 210 seconds at five minutes, before processing. A missed tick, saturation or provider cooldown adds wait.

Let `U` be the measured urgent wakeups per day. A five-minute configuration would remove **1,152 Netlify invocations/day** and yield roughly **1,152 − U fewer Edge invocations/day**, before missed, failed or duplicate host schedules. For example, 100 daily wakeups would produce 388 daily Edge attempts and a projected reduction of 1,052/day. Mixed and empty invocations have different costs. There is no verified dollar or Netlify credit estimate. Measure successful and empty wakeups, Edge and relay duration, live provider quotas, queue age by class, and pending, sent and deferred rows.

## Verification

- Native PostgreSQL 18.6 with the real `pg_net` 0.20.5 extension queued an authenticated request during an insert transaction and issued HTTP to a localhost mock only after commit. The fixture redirected the validated production-shaped URL to loopback and supplied synthetic Vault records. Rollback and a duplicate event caused no request. The test verified the request queue ACL and a simultaneous scheduled claim while the urgent owner held its transaction.
- The PGlite fixture applied the real status-sync and dispatch migrations with stub extension interfaces. It checked coalescing, role grants, an exposed queue failing closed, no wakeup for ordinary or future work, failed-wakeup recovery, priority, stale leases, and paused claims. The real campaign sync activated a due synthetic campaign before its rows were admitted.
- Local Edge and relay tests exercised authentication, urgent types, no-work behavior, concurrent immediate and scheduled attempts, stable provider keys, temporary provider failures, 429 retry headers, cancellation, consent and timeout. Existing Auth tests ran locally against unchanged signup and password-reset wiring. No test sent mail through Resend or used a hosted database.

## Configuration and rollback

Provision the dedicated `EMAIL_URGENT_SECRET` Edge setting and corresponding Vault entries `email_urgent_worker_secret`, `email_urgent_worker_url` and `email_urgent_project_key` in the intended isolated project. The URL is that project's HTTPS `/functions/v1/send-emails` endpoint. The key is its public project key. The trigger uses neither embedded credentials nor a service-role key for the HTTP request. Install or verify `pg_net` and Vault before applying `202611280006`, so the migration can revoke public access to the credential-bearing request table. The trigger declines to send if either Vault’s decrypted view or the request table is readable by application roles. Apply the existing campaign-status migration then the new dispatch migration, deploy the updated Edge worker, configure the wakeup, and validate the isolated project before publishing Netlify’s changed cadence. Check that no old email scheduler is also active. Measure scheduled burst and recovery behavior at the intended provider cap. [Supabase Vault](https://supabase.com/docs/guides/database/vault)

Removing the urgent Vault configuration stops new wakeups while leaving all existing outbox rows eligible for the scheduled sender. If rolling back the worker, allow active runs to finish and use the previous sender and claim RPC. Keep historical outbox and delivery records. No Auth configuration, financial transaction code, other worker or hosted environment was changed.
