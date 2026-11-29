# AI EARN security remediation report

**27 November 2026 · Local candidate and anonymous production observation**

## SEC-001 · Promotion mutation error disclosure

**Low · Confirmed · Fixed, hosted verification pending.** `adminDb` extracts PostgREST's error message for backend callers. All three mutation catches in `src/app/api/admin/promotions/route.ts` previously copied that string to the browser. The super-admin role gate limits exposure. This route’s MFA gap is recorded separately as AUTH-002. A raw database message can still reveal internal object names, constraints and parsing details.

The route now returns the explicit business-validation messages declared by the promotion RPCs and uses stable operation-specific codes for unexpected failures. POST, PATCH and DELETE keep their existing HTTP status and no-store behavior. No provider calls, queries, migrations, dependencies, or changes to promotion accounting were added. A small in-memory set lookup runs on the error path.

`tests/admin-endpoint-auth.test.mjs` exercises the actual handler through synthetic authenticated Supabase fixtures. It checks generic error output on all three mutations, the existing paid-plan validation message and successful creation. The targeted suite, TypeScript, ESLint and build passed. Hosted verification remains pending.

## SEC-002 · Plan publication error disclosure

**Low · Confirmed · Fixed, hosted verification pending.** The paid-plan price publication branch in `src/app/api/admin/plans/route.ts` forwarded unexpected PostgREST messages despite its super-admin and MFA gate. The route now allows the explicit database validation messages for this operation and uses `PLAN_SETTINGS_SAVE_FAILED` for unexpected failures. The change affects HTTP error text only. The route’s test checks a synthetic unexpected diagnostic, expected business rejection and successful publication. No additional runtime requests, migration or accounting changes were introduced.

## SEC-003 · Withdrawal recovery execution grants

**Low · Confirmed · Fixed, hosted verification pending.** A full migration replay surfaced three service-role withdrawal wrappers which inherited EXECUTE from PUBLIC. They each checked the service-role claim before applying any operation. The repository’s application callers use the service-role server path. The excess grant widened the database entry surface while the internal guard remained in force. No bypass of that guard was established.

`supabase/migrations/202611270004_withdrawal_admin_rpc_grants.sql` removes execution grants from PUBLIC, anon and authenticated for retry, refund and confirmed-absence wrappers. `tests/database-rls-coverage.test.mjs` covers the migration contract. In disposable PostgreSQL, the three operations remained executable to service_role and lost execution for both browser roles. The migration changes catalog privileges only. Existing authorized callers, database function bodies and payout accounting are unaffected. It adds no runtime queries and was not applied remotely.

## Open findings and approval gates

| ID | Evidence and action |
| --- | --- |
| FIN-001 / FIN-002 | Confirmed financial verification gaps. Review approved staff controls and remediation in the [financial audit](aiearn-financial-integrity-audit.md). |
| DEP-001 | Next.js 14.2.35 is outside LTS. Relevant vendor ranges include critical image-optimization advisories, App Router CSP nonce handling, middleware redirect cache behavior and Server Components resource consumption. Source config uses default image options, with no custom AVIF format or dangerous SVG options identified. Hosted exposure and adapter behavior remain unverified. [SVG advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw) · [AVIF advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2xp9-vwfh-vxw4). Source uses App Router and middleware. Hosted caching behavior, CSP request handling and specific Server Function preconditions are unverified. The vendor's September ImageResponse RCE advisory lists a 16.x-only affected range. Upgrade and adapter validation require approval. [Support policy](https://nextjs.org/support-policy) · [CSP advisory](https://github.com/vercel/next.js/security/advisories/GHSA-ffhc-5mcf-pf4q) · [Middleware advisory](https://github.com/vercel/next.js/security/advisories/GHSA-3g8h-86w9-wvmq) · [Server Components advisory](https://github.com/vercel/next.js/security/advisories/GHSA-q4gf-8mx6-v5v3) · [ImageResponse affected range](https://github.com/vercel/next.js/security/advisories/GHSA-vcvr-r3jv-pc5j) |
| AUTH-002 | All three promotion mutations require the current super-admin role and accept a session without AAL2. The SQL call is made with service-role credentials and verifies the staff role. Adding MFA to this pricing-adjacent workflow requires matching the client step-up flow and preserving existing staff access. |
| AUTH-001 | `src/app/api/usernames/availability/route.ts` uses upstream IP headers for DB rate controls. Verify the trustworthy header contract for Netlify and the retention of hashed IP counters. A user-input prefix check alone cannot establish ingress trust. |
| PRIV-001 / PRIV-002 / PRIV-003 | Partial account closure, broad CV processing input, and script-accessible session storage need scope, user-impact and provider review. |
| INFRA-001 | Confirm deployment context, production/testing project identity, Storage scope, Auth URLs, financial and provider switches. The current anonymous browser asset comparison confirmed the same public Supabase project reference on both hosts. Server-side credentials and hosted permissions remain unverified. |

## Access boundaries and hosted gaps

`src/lib/supabase/server-auth.ts` verifies bearer tokens against Auth. `src/lib/admin/auth.ts` derives staff authority from database role, primary admin identity and MFA status. Middleware applies request-origin checks, common security headers and no-store on Google callback pages. The Helius endpoint implements separate webhook authentication. Auth, MFA, origin, Google, Helius retry, RLS source contracts and representative ownership/financial gates have local tests. Their outcomes do not attest to live effective ACLs, token revocation, direct database RPC isolation or OAuth redirect settings.

Private Careers CV Storage and signed links have source and fixture coverage. Inspect deployed bucket privacy, signed URL expiry, owner and staff permissions, deletion and indirect references using an isolated project. A source inventory found 422 security-definer matching lines in 99 migrations. The synthesized catalog contains 293 security-definer routines across app schemas. All set a search path. Nineteen allow anon execution and 41 allow authenticated execution based on role grants. This includes public readers, user-scoped functions and trigger functions. The ACL counts are inventory data. Exposed routines still need independent per-function body and hosted grant review. Source grep includes superseded definitions.

## Secrets and dependencies

The tracked dotenv template has intentionally public Supabase and Turnstile settings and blank secret-name entries covered by `tests/netlify-secrets-cleanup.test.mjs`. Netlify excludes local dotenv content from the Next server handler, and the artifact-removal plugin narrows cleanup to one generated file. The prior scanner failure's logs and deployed artifacts were unavailable. Production credential exposure could not be established from that failure. Dedicated provider credentials, webhook and scheduler keys, admin identity, service role and payout signer are server-side configuration. Supabase browser credentials have public use by design. No secret values are included here.

The lockfile has 579 dependency entries and eight flagged installation scripts. Inspect scripts and provenance of `@google/genai`, `bigint-buffer`, `bufferutil`, `fsevents`, `jayson`'s nested `utf-8-validate`, `protobufjs`, `unrs-resolver` and `utf-8-validate` during clean CI installation. The portfolio includes Next 14.2.35, React/React DOM 18.3.1, Supabase JS 2.118.0, Google GenAI 2.32.0, PDF.js 5.7.284, pdf-lib 1.17.1, Solana web3.js 1.99.0 and SPL Token 0.4.15, Zod 3.25.76 and Netlify's managed adapter. The current PDF.js release is in the range Mozilla identifies for the newer scripting advisory. The Careers import calls core `getDocument` for text extraction and has no viewer scripting configuration in reviewed code. [Mozilla advisory](https://github.com/mozilla/pdf.js/security/advisories/GHSA-hq66-cqwq-w95j)

The registry audit initially failed DNS in the sandbox and succeeded with scoped access. It reported **22 package entries** including transitive/meta-vulnerabilities, comprising **1 critical, 9 high and 12 moderate**. These are package-level severities. The audit did not apply registry remediation because proposed Next.js, PDF.js, Zod and Solana changes require compatibility review. No dependency changes were made.

| ID | Dependency paths and reachability |
| --- | --- |
| DEP-001 | Next.js is deployed on the request path. Specific advisories require features such as image optimizer deployment behavior, rewrites or Server Actions. Static review found App Router and local image components, and no authored Server Actions or custom rewrites. Treat upstream critical versions as an urgent upgrade decision. |
| DEP-002 | ESLint, TypeScript ESLint, glob and minimatch are principally development tools here. Next includes a runtime PostCSS copy. User-supplied CSS processing was not found. CI and build inputs should be reviewed before prioritizing separate transitive overrides. |
| DEP-003 | PDF.js is reachable from a user-selected document in the browser. Its scripting-advisory precondition was not identified in the application's core-text extraction path. Validate worker compatibility, encoded text, font fixtures and bundle size before upgrading. |
| DEP-004 | Zod appears in Chat, Careers and admin handlers. Existing limits reduce exposure to oversized input, and the practical memory effect under ingress limits remains open. Test compatibility and validation error semantics before crossing major versions. [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) |
| DEP-005 | Solana runtime paths use web3.js and SPL Token, with transitive native bigint and JSON packages. Local tests used bigint-buffer’s JavaScript fallback. Check actual native deployment, fixed-size decoding callers and JSON trusted boundaries before choosing a supported dependency path. [CVE-2025-3194](https://nvd.nist.gov/vuln/detail/CVE-2025-3194) |

Registry package inventory at scan time follows.

| Advisory package | Registry severity | Scope |
| --- | --- | --- |
| `@next/eslint-plugin-next` | high | Transitive |
| `@solana/buffer-layout-utils` | high | Transitive |
| `@solana/spl-token` | high | Direct |
| `@solana/spl-token-group` | moderate | Transitive |
| `@solana/spl-token-metadata` | moderate | Transitive |
| `@solana/web3.js` | moderate | Direct |
| `@typescript-eslint/eslint-plugin` | moderate | Transitive |
| `@typescript-eslint/parser` | moderate | Transitive |
| `@typescript-eslint/type-utils` | moderate | Transitive |
| `@typescript-eslint/typescript-estree` | moderate | Transitive |
| `@typescript-eslint/utils` | moderate | Transitive |
| `bigint-buffer` | high | Transitive |
| `eslint-config-next` | high | Direct |
| `glob` | high | Transitive |
| `jayson` | moderate | Transitive |
| `minimatch` | moderate | Transitive |
| `next` | critical | Direct |
| `pdfjs-dist` | high | Direct |
| `postcss` | high | Transitive |
| `stream-json` | moderate | Transitive |
| `uuid` | moderate | Transitive |
| `zod` | high | Direct |
