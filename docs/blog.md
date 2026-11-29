# AI EARN Blog

## Publish and moderate

Super administrators with verified sessions and MFA use **Admin → Blog Management**. Create or edit categories and tags before drafting. The initial categories are database records. The editor accepts formatted text, Markdown paste, tables, links, and uploaded media. Use the preview to check headings, links, image descriptions, and readability before publishing. Draft autosave stores a working copy alongside any live version.

**Publish article** posts the article without sending mail. **Schedule publication** takes a date and time in the browser’s time zone and stores the corresponding UTC timestamp. Scheduled articles become public at that time without a new deployment or scheduler. Use the separate newsletter preview to enter a subject and introduction, review the eligible count, and confirm the announcement. A scheduled announcement can be cancelled through Blog Management while pending. Return to **Email Management** for campaign delivery statistics and operational emails.

Comments start in manual-approval mode. Moderators without super-administrator access cannot manage the blog. Hiding an approved root comment hides its replies from the public thread. Blog comment restrictions apply only to commenting. Disabling comments preserves existing approved discussion and disables new comments and replies. Account deletion removes the public attribution and engagement records covered by the database foreign keys.

JPEG, PNG, and WebP uploads up to 4 MiB are validated by decoding, stripped of original metadata, and stored as WebP in the private `blog-media` bucket. The app serves media publicly only while a publicly visible article references it. Public pages select a responsive image size. Review unused or abandoned uploads through the Media tab and delete them there. A reference in any current draft or publication blocks removal. A failed storage operation can be retried from the Media tab. No recurring media cleanup task is required.

## Newsletter and consent

Guest subscriptions require explicit consent, Turnstile and a one-time emailed confirmation link valid for 24 hours. The initial request sends a neutral response and the database limits verification mail per address. Registered users can subscribe with their verified address or use **Settings → Email Preferences**. A guest record is matched by verified normalized email, and registered and guest records for the same address become a single campaign recipient. Legacy consent covers product updates and offers. Blog and educational email requires an explicit subscription or topic selection.

Subscribers can change topics or opt out from the visible link in marketing email. The same link supports standard one-click unsubscribe through the worker’s existing headers. An opt-out is retained, and resubscribing requires explicit fresh consent. Hard bounce and complaint suppression still use the existing Resend webhook and suppression table. Subscribers who have opted out remain eligible for essential emails subject to the existing transactional rules.

Email is queued in the existing campaign and outbox tables and delivered by the existing `send-emails` worker. The worker checks recipient consent, hard suppression, and article publication immediately before sending. A queued blog announcement is screened if its article is archived, deleted, unpublished, or no longer matches the approved URL. Publication and announcement confirmation are separate actions. Editing a live article cannot queue another announcement. The email worker cadence is unchanged by the blog.

## Search and crawler access

Public pages render the article body, navigation, article metadata, and structured data on the server. The sitemap includes public articles and categories with at least two public articles. A category with a single article can be browsed from a filtered blog link without creating an indexable category page. The RSS feed at `/blog/rss.xml` lists recent published articles and uses their UUIDs as stable identifiers. Filter and search variants signal `noindex`. Private previews are available inside the administration UI. Published slug aliases redirect to the current public URL with HTTP 301 during normal operation.

The production robots rules keep public blog pages and images available to legitimate search bots while preserving existing private route exclusions. Netlify previews retain no-index restrictions. Cloudflare challenges are applied to the guest newsletter submission, with public article reading available without CAPTCHA or a session. Verify the actual deployed WAF/bot settings and CDN cache behavior from an unauthenticated client before promotion. If an external rule challenges legitimate crawlers, use provider-verified bot identity or published ranges with a narrow read-only blog exception. Preserve the production training policy.

- OpenAI documents `OAI-SearchBot` for search discovery and `ChatGPT-User` for user-initiated retrieval. `GPTBot` is a separate training crawler. [OpenAI crawler documentation](https://developers.openai.com/api/docs/bots)
- Google’s search crawler is `Googlebot`. `Google-Extended` is a separate control token and does not determine inclusion in Google Search. [Google crawler documentation](https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers)
- Microsoft identifies and verifies `bingbot` for Bing search. [Bing crawler verification](https://www.bing.com/webmasters/help/how-to-verify-bingbot-3905dc26)
- Perplexity documents `PerplexityBot` for search and `Perplexity-User` for user-requested retrieval. [Perplexity crawler documentation](https://docs.perplexity.ai/docs/resources/perplexity-crawlers)

## Release checks

1. Apply the three `202611290001` through `202611290003` migrations in order on an isolated staging Supabase project with the existing email schema. Verify the private media bucket, public read RPCs, and role grants.
2. Stage the updated `send-emails` worker with the blog database migrations and web build. Use test email transport in staging. Keep existing Auth SMTP, security, and payment templates. Configure the existing Turnstile site and secret keys for the intended host and verify the `newsletter_subscribe` action. Verify the configured HTTPS application origin in the newsletter and email links.
3. Test newsletter verification, preexisting and queued unsubscribe behavior, campaign cancellation, and bounce suppression before enabling a real campaign. Measure campaign construction and delivery at the intended audience size and provider limits.
4. Verify 200 article HTML, 404 draft and missing pages, 301 aliases, sitemap and RSS membership, direct media access, and no-index headers on the staging host. Check that a supervisor with MFA can publish and that a moderator cannot publish or read the subscriber directory.
5. Review the migration and test evidence before publishing. The blog changes have not been deployed to AI EARN production.

If a linked push stopped at `202611290002` with `42501` on `newsletter_confirmed_auth_email`, use the corrected migration. It resolves normalized verified addresses in a set-based query for bulk recipient work and requires no Auth table ownership. Confirm the linked project and run `npx supabase db push --linked --dry-run` first. The newsletter migration is transactional. If its failed version is still pending, retry the push with the corrected file. Do not mark a failed migration applied or change ownership of `auth.users`. [Supabase migration CLI](https://supabase.com/docs/reference/cli/introduction#supabase-db-push)

Local tests use synthetic records. Set `BLOG_PGLITE_MODULE` to an installed PGlite entry point for the database fixtures. The HTTP fixture in `tests/blog-http.test.mjs` uses a production Next build configured to loopback and reads no real subscriber data. Set `BLOG_HTTP_TEST=1` to enable it, with `BLOG_PLAYWRIGHT_MODULE` set to a local Playwright entry point for responsive and editor coverage.
