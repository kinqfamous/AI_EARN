# IndexNow notifications

AI EARN uses the shared IndexNow endpoint (`https://api.indexnow.org/indexnow`) with a UTF-8 ownership key at `https://aiearn.chat/1ad3556254bc06eda104297042aadc4c2f26548399f7b5f8d342c575b956a0cb.txt`.

The only current canonical URLs accepted are `/` and `/roadmap`. The URL validator also supports canonical `/docs/{slug}` paths for future public documentation; callers must connect it only to pages that are publicly rendered, published, and included in the sitemap. Authentication, API, dashboard, account, game, withdrawal, and admin paths are rejected.

## Netlify environment

Configure these in the production Netlify environment before enabling live notifications:

- `INDEXNOW_KEY`: the exact 64-character value in the root verification file above.
- `INDEXNOW_DEPLOY_TOKEN`: a separately generated high-entropy bearer secret used only by the local Netlify deploy plugin to call the protected notification route. Do not commit this value or use the public IndexNow key as this token.

The build plugin runs only after a successful production deploy. It compares `CACHED_COMMIT_REF` to `COMMIT_REF` and notifies only when the homepage/metadata or roadmap source files changed. Deploy previews, local builds, and unrelated production deploys do not submit URLs. Roadmap publication/rollback through the existing release workflow submits `/roadmap` only when that release includes a roadmap document. The primary-admin MFA-protected `POST /api/admin/indexnow` action supports a one-time submission of the existing homepage and roadmap.

Notifications are best effort and cannot fail a content publication or deploy. The server enforces the canonical URL allowlist, deduplicates repeated event IDs, bounds retries and timeouts, and applies a per-warm-instance request cap. IndexNow acceptance means the endpoint received the URLs; it does not guarantee crawling, indexing, ranking, or Google submission. No notification is sent merely because a visitor requests a page.

Approved AI knowledge entries are currently available to the chat assistant, not as public indexable HTML pages, so they are deliberately not submitted. When public documentation routes are implemented, connect their approved publish/update/archive lifecycle to `submitIndexNow` using `/docs/{slug}` and include those routes in the sitemap.
